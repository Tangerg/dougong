import { freezeAbortReason } from './abort-reason.js';
import { assertSynchronous } from './async-result.js';
import type { CancellationSignal as SignalProtocol } from './cancellation-signal.js';
import { reportUnhandledError } from './unhandled-error.js';

export interface CancellationSource extends Disposable {
  readonly signal: CancellationSignal;
  readonly abort: (reason?: unknown) => void;
}

type Listener = (reason: unknown) => unknown;
type Observer = Subscription | Cancellation;

// A retained subscription holds its source only until delivery or explicit disposal.
class Subscription {
  #binding: { listener: Listener; owner: Cancellation } | undefined;

  constructor(listener: Listener, owner: Cancellation) {
    this.#binding = { listener, owner };
  }

  readonly handle = Object.freeze({
    [Symbol.dispose]: () => {
      this.#binding?.owner.remove(this);
      this.#binding = undefined;
    },
  });

  deliver(reason: unknown) {
    const binding = this.#binding;
    this.#binding = undefined;
    if (binding) {
      const { listener } = binding;
      assertSynchronous(listener(reason), 'Abort listeners must be synchronous');
    }
  }
}

// Creating an Error captures a stack, and most cancelled work never asks why.
class Cancelled {
  #reason: unknown;

  constructor(reason: unknown) {
    this.#reason = reason;
  }

  get reason() {
    if (this.#reason === undefined) this.#reason = freezeAbortReason();
    return this.#reason;
  }
}

// The graph owns cancellation even when no observer has asked for a signal.
export class Cancellation implements Disposable {
  #state: Observer | Set<Observer> | Cancelled | undefined;
  #parents: readonly Cancellation[] | undefined;
  #signal: CancellationSignal | undefined;

  constructor(parents?: readonly CancellationSignal[]) {
    if (!parents?.length) return;
    const sources = parents.map(ownerOf);
    for (const parent of sources) {
      if (parent.#state instanceof Cancelled) {
        this.#state = parent.#state;
        return;
      }
    }
    this.#parents = sources;
    for (const parent of sources) parent.#observe(this);
  }

  get signal() {
    return (this.#signal ??= new CancellationSignal(this));
  }

  get aborted() {
    return this.#state instanceof Cancelled;
  }

  get reason() {
    return this.#state instanceof Cancelled ? this.#state.reason : undefined;
  }

  subscribe(listener: Listener) {
    if (typeof listener !== 'function') throw new TypeError('Abort listener must be a function');
    const subscription = new Subscription(listener, this);
    const cancelled = this.#observe(subscription);
    if (cancelled) subscription.deliver(cancelled.reason);
    return subscription.handle;
  }

  // A cancellation chain has one outgoing edge at each step. Only fan-out needs a set.
  #observe(entry: Observer): Cancelled | undefined {
    const current = this.#state;
    if (current instanceof Cancelled) return current;
    if (!current) this.#state = entry;
    else if (current instanceof Set) current.add(entry);
    else if (current !== entry) this.#state = new Set([current, entry]);
    return undefined;
  }

  remove(entry: Observer) {
    if (this.#state === entry) this.#state = undefined;
    else if (this.#state instanceof Set) this.#state.delete(entry);
  }

  [Symbol.dispose]() {
    if (!this.#parents) return;
    for (const parent of this.#parents) parent.remove(this);
    this.#parents = undefined;
  }

  abort(reason?: unknown) {
    if (!this.aborted) Cancellation.abortAll([this], reason);
  }

  // Consume the worklist and publish the whole reachable graph before any observer
  // can cancel a competing parent.
  static abortAll(pending: Cancellation[], reason?: unknown) {
    const cancelled = new Cancelled(reason);
    const listeners: Subscription[] = [];
    const enqueue = (entry: Observer) => {
      if (entry instanceof Subscription) listeners.push(entry);
      else pending.push(entry);
    };
    for (const source of pending) {
      const entries = source.#state;
      if (entries instanceof Cancelled) continue;
      source.#state = cancelled;
      source[Symbol.dispose]();
      if (entries instanceof Set) for (const entry of entries) enqueue(entry);
      else if (entries) enqueue(entries);
    }
    for (const subscription of listeners) {
      try {
        subscription.deliver(cancelled.reason);
      } catch (error) {
        reportUnhandledError(error);
      }
    }
  }
}

let ownerOf: (signal: CancellationSignal) => Cancellation;

class CancellationSignal implements SignalProtocol {
  readonly #owner: Cancellation;

  constructor(owner: Cancellation) {
    if (!(owner instanceof Cancellation))
      throw new TypeError('Expected a Dougong cancellation source');
    this.#owner = owner;
    Object.freeze(this);
  }

  // The constructor is reachable through the signal. Keep the reverse lookup private.
  static {
    ownerOf = (signal) => {
      if (typeof signal !== 'object' || signal === null || !(#owner in signal))
        throw new TypeError('Expected a Dougong cancellation signal');
      return signal.#owner;
    };
  }

  get aborted() {
    return this.#owner.aborted;
  }

  get reason() {
    return this.#owner.reason;
  }

  readonly throwIfAborted = () => {
    if (this.aborted) throw this.reason;
  };

  readonly onAbort: SignalProtocol['onAbort'] = (listener: Listener) =>
    this.#owner.subscribe(listener);
}

Object.freeze(CancellationSignal.prototype);
export type { CancellationSignal };

export function requireCancellationSignal(signal: CancellationSignal) {
  ownerOf(signal);
  return signal;
}

export function createCancellation(...parents: readonly CancellationSignal[]): CancellationSource {
  const owner = new Cancellation(parents);
  return Object.freeze({
    signal: owner.signal,
    abort: (reason?: unknown) => owner.abort(reason),
    [Symbol.dispose]: () => owner[Symbol.dispose](),
  });
}
