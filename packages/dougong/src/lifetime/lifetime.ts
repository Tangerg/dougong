import { combineErrors, DougongError } from '../errors.js';
import { isCancellationReason } from './cancellation.js';

export type Cleanup = () => unknown;

/**
 * Owns resources and work. When it ends, it aborts the signal, waits for its children and its work,
 * and then runs the cleanups one after the other in reverse order.
 */
export interface LifetimeContext {
  readonly signal: AbortSignal;
  /** Accepted until the last cleanup has ended, so ending work can hand over what it acquired. */
  readonly defer: (cleanup: Cleanup) => void;
  readonly child: (label: string) => ChildLifetime;
  /** Runs work that the Lifetime waits for. Its result and its failure belong to the caller. */
  readonly track: <T>(work: (signal: AbortSignal) => T) => Promise<Awaited<T>>;
  /**
   * Runs the task in the background, once this call has returned. Its failure goes to `onError` of
   * the Host. The returned function aborts the task and waits for its end.
   */
  readonly spawn: (task: (signal: AbortSignal) => unknown) => () => Promise<void>;
}

export interface ChildLifetime extends LifetimeContext {
  /** Its own work must not wait for this. Rejects if something could not be released. */
  readonly dispose: () => Promise<void>;
}

/** A quarantined Lifetime could not release everything. Its parent then keeps its own resources. */
export type LifetimePhase = 'active' | 'disposing' | 'disposed' | 'quarantined';

/**
 * What has not ended yet. A Lifetime that is disposing waits for its children, then for its work,
 * and then for the cleanup that was registered last.
 */
export interface LifetimeSnapshot {
  readonly label: string;
  readonly phase: LifetimePhase;
  readonly work: number;
  readonly cleanups: number;
  readonly error: unknown;
  readonly children: readonly LifetimeSnapshot[];
}

export class Lifetime implements ChildLifetime {
  readonly #label: string;
  readonly #report: (error: unknown) => void;
  readonly #parent: Lifetime | undefined;
  readonly #controller = new AbortController();
  readonly #children = new Set<Lifetime>();
  readonly #cleanups: Cleanup[] = [];
  #phase: LifetimePhase = 'active';
  #work = 0;
  #workEnded: (() => void) | undefined;
  #disposal: PromiseWithResolvers<void> | undefined;
  #error: unknown;

  constructor(label: string, report: (error: unknown) => void, parent?: Lifetime) {
    this.#label = label;
    this.#report = report;
    this.#parent = parent;
  }

  readonly signal = this.#controller.signal;

  readonly defer = (cleanup: Cleanup) => {
    if (this.#phase === 'disposed' || this.#phase === 'quarantined')
      throw closed(`Lifetime '${this.#label}'`);
    this.#cleanups.push(cleanup);
  };

  readonly child = (label: string): ChildLifetime => {
    this.#requireActive();
    const child = new Lifetime(label, this.#report, this);
    this.#children.add(child);
    return child;
  };

  readonly track = async <T>(work: (signal: AbortSignal) => T): Promise<Awaited<T>> => {
    this.#requireActive();
    this.#work++;
    try {
      return await work(this.signal);
    } finally {
      if (--this.#work === 0) this.#workEnded?.();
    }
  };

  readonly spawn = (task: (signal: AbortSignal) => unknown) => {
    this.#requireActive();
    const controller = new AbortController();
    const abort = () => controller.abort();
    this.signal.addEventListener('abort', abort);
    const run = async () => {
      try {
        if (!controller.signal.aborted) await task(controller.signal);
      } catch (error) {
        if (!isCancellationReason(controller.signal, error)) this.#report(error);
      } finally {
        this.signal.removeEventListener('abort', abort);
      }
    };
    const ended = this.track(() => Promise.resolve().then(run));
    return () => {
      controller.abort();
      return ended;
    };
  };

  readonly dispose = (): Promise<void> => {
    if (this.#disposal) return this.#disposal.promise;
    const disposal = (this.#disposal = Promise.withResolvers<void>());
    this.#phase = 'disposing';
    this.#controller.abort();
    const children = Array.from(this.#children, (child) => child.dispose());
    this.#release(children).then(disposal.resolve, disposal.reject);
    return disposal.promise;
  };

  snapshot(): LifetimeSnapshot {
    return {
      label: this.#label,
      phase: this.#phase,
      work: this.#work,
      cleanups: this.#cleanups.length,
      error: this.#error,
      children: Array.from(this.#children, (child) => child.snapshot()),
    };
  }

  #requireActive() {
    if (this.#phase !== 'active') throw closed(`Lifetime '${this.#label}'`);
  }

  async #release(children: ReadonlyArray<Promise<void>>) {
    const errors: unknown[] = [];
    for (const outcome of await Promise.allSettled(children))
      if (outcome.status === 'rejected') errors.push(outcome.reason);
    if (this.#work) await new Promise<void>((resolve) => (this.#workEnded = resolve));
    const childrenReleased = !errors.length;
    while (childrenReleased && this.#cleanups.length) {
      const last = this.#cleanups.length - 1;
      const cleanup = this.#cleanups[last]!;
      try {
        await cleanup();
      } catch (error) {
        errors.push(error);
      }
      this.#cleanups.splice(last, 1);
    }
    if (errors.length) {
      this.#phase = 'quarantined';
      this.#error = combineErrors(errors, `Lifetime '${this.#label}' could not release everything`);
      throw this.#error;
    }
    this.#phase = 'disposed';
    if (this.#parent) this.#parent.#children.delete(this);
  }
}

export function register(owners: readonly LifetimeContext[], add: () => () => void): () => void {
  const signals = owners.map(({ signal }) => signal);
  if (signals.some(({ aborted }) => aborted)) throw closed('The Lifetime');
  const remove = add();
  const end = () => {
    for (const signal of signals) signal.removeEventListener('abort', end);
    remove();
  };
  for (const signal of signals) signal.addEventListener('abort', end);
  return end;
}

function closed(lifetime: string) {
  return new DougongError('LIFETIME_DISPOSED', `${lifetime} is closed`);
}
