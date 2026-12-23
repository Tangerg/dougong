import { armDeadline, type ScheduleDeadline } from '../primitives/deadline.js';
import {
  Cancellation,
  requireCancellationSignal,
  type CancellationSignal,
} from '../primitives/cancellation.js';
import { DougongError, lifetimeDisposedCode } from '../errors/dougong-error.js';
import { RecordedFailure, type ErrorSnapshot } from '../errors/recorded-failure.js';
import { assertTrimmedText } from '../primitives/text.js';
import { observeCompletion, onPromiseSettlement } from '../primitives/async-result.js';
import { batchSnapshotNotifications } from '../observation/snapshot-view.js';
import type {
  LifetimePhase,
  LifetimeSnapshot,
  ObligationKind,
  UnresolvedObligation,
} from './lifetime-diagnostics.js';
import {
  Obligation,
  TaskRecord,
  claimResource,
  markControlHandle,
  runDeferred,
  throwReleaseFailure,
  type BackgroundTask,
  type Cleanup,
  type ReleaseOutcome,
  type Task,
} from './obligations.js';
import type { Awaitable, Resource } from './resource.js';

type AcquisitionResult<T> = T & NoInfer<Awaited<T> extends Resource ? unknown : never>;

export interface LifetimeContext {
  readonly signal: CancellationSignal;
  readonly use: <T extends Resource>(resource: T) => T;
  readonly defer: (cleanup: Cleanup) => AsyncDisposable;
  readonly child: (label: string) => ChildLifetime;
  readonly spawn: <T>(task: BackgroundTask<T>) => Task<Awaited<T>>;
  readonly track: <P extends Promise<unknown>>(start: (signal: CancellationSignal) => P) => P;
  readonly run: <T>(task: BackgroundTask<T>, signal?: CancellationSignal) => Promise<Awaited<T>>;
  readonly acquire: <T>(
    factory: (signal: CancellationSignal) => AcquisitionResult<T>,
  ) => Promise<Awaited<T>>;
  readonly interrupt: (callback: Cleanup) => Disposable;
}

export interface ChildLifetime extends LifetimeContext, AsyncDisposable {
  [Symbol.asyncDispose](): Promise<void>;
}

export interface LifetimeOptions {
  readonly label: string;
  readonly report: (error: unknown) => void;
  // Hears each failed release once, when it happens, and returns the record its diagnostics share.
  readonly releaseFailed?: ((reason: unknown) => ErrorSnapshot) | undefined;
  readonly changed?: (() => void) | undefined;
  readonly shutdownDeadline?: ScheduleDeadline | undefined;
}

// A retained terminal handle must not keep external authorities or callbacks alive.
interface LifetimeBinding {
  readonly shutdownDeadline: ScheduleDeadline | undefined;
  readonly root: Lifetime;
  readonly parent: Lifetime | undefined;
  readonly report: (error: unknown) => void;
  readonly releaseFailed: (reason: unknown) => ErrorSnapshot;
  readonly changed: (() => void) | undefined;
}

type WorkKind = 'tasks' | 'acquisitions' | 'foreground';

const empty = Object.freeze([]);

// Releasing an entry can remove other entries. Visit the original registrations in reverse order.
function reverseSnapshot<T>(entries: ReadonlySet<T> | undefined): readonly T[] {
  return entries?.size ? [...entries].reverse() : empty;
}

export class Lifetime {
  // A scope can outlive every public handle while its work is still active.
  static readonly #contexts = new WeakMap<LifetimeContext, Lifetime>();
  readonly #label: string;
  readonly #cancellation = new Cancellation();
  readonly #work: Record<WorkKind, number> = { tasks: 0, acquisitions: 0, foreground: 0 };
  readonly #obligations: Partial<Record<ObligationKind, Set<Obligation>>> = {};
  #failures: Map<Obligation, { reason: unknown; unresolved: UnresolvedObligation }> | undefined;
  #children: Set<Lifetime> | undefined;
  #binding: LifetimeBinding | undefined;
  #operations: { targets: WeakMap<() => object, object> | undefined } | undefined;
  #phase: LifetimePhase = 'active';
  #sequence = 0;
  #drained: (() => void) | undefined;
  // The shutdown itself, the first caller's wait for it, and the receipt a public handle returns.
  #settled: Promise<ReleaseOutcome> | undefined;
  #completion: Promise<ReleaseOutcome> | undefined;
  #receipt: Promise<void> | undefined;
  #cachedSnapshot: LifetimeSnapshot | undefined;
  #childSnapshots: LifetimeSnapshot['children'] | undefined;

  constructor(options: LifetimeOptions, parent?: Lifetime) {
    assertTrimmedText(options.label, 'Lifetime label');
    this.#label = options.label;
    this.#binding = {
      root: parent ? parent.#root : this,
      parent,
      report: options.report,
      releaseFailed: options.releaseFailed ?? ((reason) => RecordedFailure.capture(reason)),
      changed: options.changed,
      shutdownDeadline: options.shutdownDeadline,
    };
  }

  static of(context: LifetimeContext): Lifetime {
    const lifetime = Lifetime.#contexts.get(context);
    if (!lifetime) throw new TypeError('Expected a Dougong Lifetime');
    return lifetime;
  }

  createContext(): LifetimeContext {
    return this.#context({});
  }

  get #root(): Lifetime {
    return this.#binding?.root ?? this;
  }

  #context<Rights extends object>(rights: Rights): LifetimeContext & Rights {
    const handle = Object.freeze({
      ...rights,
      signal: this.signal,
      use: this.use.bind(this),
      defer: this.defer.bind(this),
      child: this.child.bind(this),
      spawn: this.spawn.bind(this),
      track: this.track.bind(this),
      run: this.run.bind(this),
      acquire: this.acquire.bind(this),
      interrupt: this.interrupt.bind(this),
    });
    Lifetime.#contexts.set(handle, this);
    return markControlHandle(handle);
  }

  // Only live methods need their targets. They share a revocation point, never a reference
  // back to the Lifetime after shutdown, even if cleanup failed and the Host is quarantined.
  bind<T extends object>(target: T): () => T {
    this.requireActive();
    const operations = (this.#operations ??= { targets: new WeakMap() });
    const read = (): T => {
      const current = operations.targets?.get(read);
      if (!current) throw new DougongError(lifetimeDisposedCode, 'Lifetime is closed');
      return current as T;
    };
    operations.targets!.set(read, target);
    return read;
  }

  resolveOwner(context?: LifetimeContext): Lifetime {
    this.requireActive();
    if (context === undefined) return this;
    // An Instance issues both operation scopes from its root. A child keeps that root
    // for its entire live generation, regardless of nesting depth.
    const owner = Lifetime.#contexts.get(context);
    if (!owner || owner.#root !== this)
      throw new TypeError('Lifetime owner must belong to the current scope tree');
    owner.requireActive();
    return owner;
  }

  *#tree(): IterableIterator<Lifetime> {
    const stack: Lifetime[] = [this];
    while (stack.length) {
      const scope = stack.pop()!;
      yield scope;
      for (const child of reverseSnapshot(scope.#children)) stack.push(child);
    }
  }

  get signal() {
    return this.#cancellation.signal;
  }
  get phase() {
    return this.#phase;
  }
  // The actual shutdown. A deadline ends a caller's wait without settling this.
  get settled() {
    return this.#settled!;
  }
  get acceptsWork() {
    return this.#phase === 'active';
  }
  get busy(): boolean {
    for (const scope of this.#tree()) if (scope.#work.foreground > 0) return true;
    return false;
  }

  requireActive() {
    if (!this.acceptsWork)
      throw new DougongError(lifetimeDisposedCode, 'Lifetime is closed to new work');
  }

  snapshot(): LifetimeSnapshot {
    if (this.#cachedSnapshot) return this.#cachedSnapshot;
    const pending: Lifetime[] = [this];
    for (const scope of pending) {
      if (scope.#childSnapshots || !scope.#children) continue;
      for (const child of scope.#children) if (!child.#cachedSnapshot) pending.push(child);
    }
    for (const scope of pending.reverse()) {
      const { cleanup, interrupt, publication } = scope.#obligations;
      const children = (scope.#childSnapshots ??= scope.#children?.size
        ? Object.freeze(Array.from(scope.#children, (child) => child.#cachedSnapshot!))
        : empty);
      scope.#cachedSnapshot = Object.freeze({
        label: scope.#label,
        phase: scope.#phase,
        cleanups: cleanup?.size ?? 0,
        interrupts: interrupt?.size ?? 0,
        publications: publication?.size ?? 0,
        ...scope.#work,
        unresolved: scope.#failures?.size
          ? Object.freeze(Array.from(scope.#failures.values(), ({ unresolved }) => unresolved))
          : empty,
        children,
      });
    }
    return this.#cachedSnapshot!;
  }

  use<T extends Resource>(resource: T): T {
    this.requireActive();
    this.#own('cleanup', claimResource(resource));
    return resource;
  }

  defer(cleanup: Cleanup): AsyncDisposable {
    this.requireActive();
    if (typeof cleanup !== 'function') throw new TypeError('Cleanup must be a function');
    const obligation = this.#own('cleanup', cleanup);
    return markControlHandle(Object.freeze({ [Symbol.asyncDispose]: () => obligation.dispose() }));
  }

  // Admission precedes acquiring the reference the cleanup releases.
  registerSynchronousCleanup(acquire: () => () => void): Disposable {
    this.requireActive();
    return this.#ownNow('cleanup', acquire());
  }

  // Shutdown withdraws publications before it cancels anything.
  registerPublication(withdraw: () => void): Disposable {
    this.requireActive();
    return this.#ownNow('publication', withdraw);
  }

  interrupt(callback: Cleanup): Disposable {
    this.requireActive();
    if (typeof callback !== 'function') throw new TypeError('Interrupt must be a function');
    const obligation = this.#own('interrupt', callback);
    return markControlHandle(Object.freeze({ [Symbol.dispose]: () => obligation.forget() }));
  }

  child(label: string): ChildLifetime {
    this.requireActive();
    const child = new Lifetime({ label, ...this.#binding! }, this);
    (this.#children ??= new Set()).add(child);
    this.#childSnapshots = undefined;
    this.#changed();
    // Native await using on Node 24.22.2 rejects a bound disposal method.
    return child.#context({ [Symbol.asyncDispose]: () => child.stop() });
  }

  spawn<T>(task: BackgroundTask<T>): Task<Awaited<T>> {
    this.#admitTask(task);
    return this.#startTask(task, this.#binding!.report).control();
  }

  // The caller owns the operation's receipt. Shutdown owns only its settlement.
  track<P extends Promise<unknown>>(start: (signal: CancellationSignal) => P): P {
    this.#admitTask(start);
    const end = this.#begin('tasks');
    try {
      const original = start(this.signal);
      onPromiseSettlement(original, end, end);
      return original;
    } catch (error) {
      end();
      throw error;
    }
  }

  // The caller receives the failure, so it is not also sent to the error reporter. Its signal
  // cancels only this work; shutdown still cancels and joins it.
  run<T>(task: BackgroundTask<T>, signal?: CancellationSignal): Promise<Awaited<T>> {
    try {
      if (signal !== undefined) requireCancellationSignal(signal).throwIfAborted();
      this.#admitTask(task);
      return this.#startTask(task, undefined, signal).result;
    } catch (error) {
      return Promise.reject(error);
    }
  }

  #admitTask(task: unknown) {
    this.requireActive();
    if (typeof task !== 'function') throw new TypeError('Task must be a function');
  }

  #startTask<T>(
    task: BackgroundTask<T>,
    report: ((error: unknown) => void) | undefined,
    caller?: CancellationSignal,
  ) {
    return new TaskRecord(task, this.signal, caller, report, this.#begin('tasks'));
  }

  acquire<T>(factory: (signal: CancellationSignal) => AcquisitionResult<T>): Promise<Awaited<T>> {
    this.requireActive();
    if (typeof factory !== 'function') throw new TypeError('Acquisition must be a function');
    const end = this.#begin('acquisitions');
    const completion = runDeferred<T>(() => factory(this.signal)).then(
      async (resource): Promise<Awaited<T>> => {
        const obligation = this.#own('cleanup', claimResource(resource as Resource));
        // Sealing closes ingress while consumers can still depend on already admitted acquisitions.
        if (this.signal.aborted) {
          await obligation.dispose();
          throw this.signal.reason;
        }
        return resource;
      },
    );
    // Shutdown joins its own settlement reaction, never an application-overridable result.
    void completion.then(end, end);
    return completion;
  }

  async borrow<T>(callback: () => Awaitable<T>): Promise<Awaited<T>> {
    this.requireActive();
    if (typeof callback !== 'function') throw new TypeError('Borrow callback must be a function');
    const end = this.#begin('foreground');
    try {
      return await callback();
    } finally {
      end();
    }
  }

  borrowSync<T>(callback: () => T): T {
    this.requireActive();
    const { report } = this.#binding!;
    const end = this.#begin('foreground');
    let pending = false;
    try {
      const result = callback();
      // A contract error cannot stop work that already has access to the provider.
      pending = observeCompletion(result, end, (error) => {
        end();
        report(error);
      });
      if (pending) throw new TypeError('Borrow callback must be synchronous');
      return result;
    } finally {
      if (!pending) end();
    }
  }

  // A lease is the foreground obligation of a borrow whose holder, not a callback, decides its end.
  // Shutdown can withdraw and cancel first. Cleanup joins the borrow until the holder releases it.
  tryLease<Entry, T>({ entry, value }: { readonly entry: Entry; readonly value: T }) {
    if (!this.acceptsWork) return undefined;
    let binding: { readonly value: T; readonly end: () => void } | undefined = {
      value,
      end: this.#begin('foreground'),
    };
    return markControlHandle(
      Object.freeze({
        entry,
        get value() {
          if (!binding) throw new DougongError(lifetimeDisposedCode, 'Lease has been released');
          return binding.value;
        },
        [Symbol.dispose]() {
          const current = binding;
          // Ending the borrow can synchronously notify diagnostics.
          binding = undefined;
          current?.end();
        },
      }),
    );
  }

  // Shutdown joins all work. Its ingress is closed, so only the last end can wake it.
  #begin(kind: WorkKind): () => void {
    this.#work[kind]++;
    this.#changed();
    return () => {
      this.#work[kind]--;
      if (!this.#working) this.#drained?.();
      this.#changed();
    };
  }

  get #working() {
    const { tasks, acquisitions, foreground } = this.#work;
    return tasks + acquisitions + foreground > 0;
  }

  #seal() {
    if (this.#phase !== 'active') return;
    this.#phase = 'sealed';
    this.#invalidateSnapshot();
  }

  block() {
    for (const scope of this.#tree()) scope.#seal();
    this.#changed();
  }

  // An abort listener can enter any peer whose setup is still running.
  static cancelPreparation(roots: Iterable<Lifetime>, reason: unknown) {
    batchSnapshotNotifications(() => {
      const sources: Cancellation[] = [];
      for (const root of roots) {
        root.block();
        for (const scope of root.#tree()) sources.push(scope.#cancellation);
      }
      Cancellation.abortAll(sources, reason);
    });
  }

  stop(): Promise<void> {
    return (this.#receipt ??= Object.freeze(this.retire().then(throwReleaseFailure)));
  }

  // Joins the shutdown of this tree, starting it if necessary. Each caller that waits has its own
  // deadline, so descendants that leave with this scope share this one.
  retire(): Promise<ReleaseOutcome> {
    if (this.#completion) return this.#completion;
    const { promise, resolve } = Promise.withResolvers<ReleaseOutcome>();
    // Withdrawal, cancellation and the scheduler can all reenter this Lifetime.
    this.#completion = promise;
    batchSnapshotNotifications(() => {
      if (!this.#settled) this.#beginShutdown();
      void this.settled.then(resolve);
      // The shutdown releases its alarms when it ends, so a wait that comes later needs none.
      if (this.#phase !== 'disposing') return;
      const { shutdownDeadline } = this.#binding!;
      if (shutdownDeadline) this.#arm(shutdownDeadline, resolve);
    });
    return promise;
  }

  #beginShutdown() {
    const entering: Lifetime[] = [];
    for (const scope of this.#tree()) if (!scope.#settled) entering.push(scope);
    // Every join exists before a withdrawal or cancellation can reenter a child or its parent.
    for (const scope of entering) {
      scope.#phase = 'disposing';
      scope.#invalidateSnapshot();
      scope.#settled = scope.#finishShutdown();
    }
    for (const scope of entering)
      for (const publication of scope.#obligations.publication ?? []) publication.releaseNow();
    this.#changed();
    Cancellation.abortAll(entering.map((scope) => scope.#cancellation));
  }

  // A deadline ends the wait and quarantines this scope. The shutdown itself goes on.
  #arm(schedule: ScheduleDeadline, endWait: (outcome: ReleaseOutcome) => void) {
    let disarm: (() => void) | undefined;
    const alarm = this.#own('shutdown', () => disarm?.());
    const expire = (reason: unknown) => {
      this.#phase = 'quarantined';
      alarm.expire(reason);
      endWait({ reason });
    };
    try {
      disarm = armDeadline(schedule, () =>
        expire(
          new DougongError(
            'SHUTDOWN_TIMEOUT',
            'Lifetime shutdown did not complete before its deadline',
          ),
        ),
      );
    } catch (error) {
      expire(error);
    }
  }

  async #finishShutdown(): Promise<ReleaseOutcome> {
    // An abort listener can finish the work itself and withdraw the interruption meant for it.
    await Promise.resolve();
    const interruptions = reverseSnapshot(this.#obligations.interrupt);
    // One of them may await work that another one unblocks.
    if (interruptions.length)
      await Promise.all(interruptions.map((interruption) => interruption.release()));
    if (this.#working)
      await new Promise<void>((resolve) => {
        this.#drained = resolve;
      });
    const errors: unknown[] = [];
    // A child's deadline ends its caller's wait, not its use of parent-owned resources.
    for (const child of this.#children ?? empty) {
      const failure = await child.settled;
      if (failure) errors.push(failure.reason);
    }
    if (!errors.length)
      for (const cleanup of reverseSnapshot(this.#obligations.cleanup)) await cleanup.release();
    return batchSnapshotNotifications(() => this.#settle(errors));
  }

  #settle(errors: unknown[]): ReleaseOutcome {
    for (const alarm of this.#obligations.shutdown ?? []) alarm.releaseNow();
    // Cleanup can outlive a deadline. Revoke before observers see either terminal result.
    if (this.#operations) this.#operations.targets = undefined;
    for (const { reason } of this.#failures?.values() ?? []) errors.push(reason);
    if (errors.length) {
      this.#phase = 'quarantined';
      this.#changed();
      return {
        reason: new AggregateError(errors, 'Lifetime has unresolved cleanup obligations'),
      };
    }
    this.#phase = 'disposed';
    const { parent } = this.#binding!;
    if (parent) parent.#children!.delete(this);
    this.#changed();
    this.#binding = undefined;
    return undefined;
  }

  #own(kind: ObligationKind, release: Cleanup): Obligation {
    const id = ++this.#sequence;
    const owned = (this.#obligations[kind] ??= new Set());
    const obligation: Obligation = new Obligation({
      release,
      released: () => {
        owned.delete(obligation);
        this.#failures?.delete(obligation);
        this.#changed();
      },
      // The first notification of a failure must already show the obligation it leaves behind.
      failed: (reason) =>
        batchSnapshotNotifications(() => {
          const error = this.#binding!.releaseFailed(reason);
          const unresolved = Object.freeze({ id, kind, error });
          (this.#failures ??= new Map()).set(obligation, { reason, unresolved });
          this.#changed();
        }),
    });
    owned.add(obligation);
    this.#changed();
    return obligation;
  }

  #ownNow(kind: ObligationKind, release: () => void): Disposable {
    const obligation = this.#own(kind, release);
    return markControlHandle(
      Object.freeze({ [Symbol.dispose]: () => throwReleaseFailure(obligation.releaseNow()) }),
    );
  }

  // Invalidate each materialized ancestor once. A local count change preserves this scope's
  // children, while its parent must drop the array that contains the old snapshot.
  #invalidateSnapshot() {
    let scope: Lifetime | undefined = this;
    while (scope && scope.#cachedSnapshot) {
      scope.#cachedSnapshot = undefined;
      scope = scope.#binding?.parent;
      if (scope) scope.#childSnapshots = undefined;
    }
  }

  #changed() {
    this.#invalidateSnapshot();
    this.#binding?.changed?.();
  }
}
