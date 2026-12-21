import { armDeadline, type ScheduleDeadline } from '../primitives/deadline.js';
import {
  Cancellation,
  requireCancellationSignal,
  type CancellationSignal,
} from '../primitives/cancellation.js';
import { DougongError, lifetimeDisposedCode } from '../errors/dougong-error.js';
import type { ErrorSnapshot } from '../errors/recorded-failure.js';
import { assertTrimmedText } from '../primitives/text.js';
import {
  assertSynchronous,
  observeCompletion,
  onPromiseSettlement,
  runDeferred,
} from '../primitives/async-result.js';
import { batchSnapshotNotifications } from '../observation/snapshot-view.js';
import type {
  LifetimePhase,
  LifetimeSnapshot,
  ObligationKind,
  UnresolvedObligation,
} from './lifetime-diagnostics.js';
import {
  CleanupRecord,
  PublicationRecord,
  TaskRecord,
  claimResource,
  createDisposalReason,
  markControlHandle,
  type BackgroundTask,
  type Cleanup,
  type CleanupKind,
  type CleanupProtocol,
  type Task,
} from './obligations.js';
import { ReleaseFailure, type ReleaseOutcome, throwReleaseFailure } from './release-failure.js';
import type { Awaitable, Publication, Resource } from './resource.js';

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
  readonly joinedFailure?: ((failure: ReleaseFailure) => void) | undefined;
  readonly unjoinedFailure?: ((failure: ReleaseFailure) => void) | undefined;
  readonly changed?: (() => void) | undefined;
  readonly shutdownDeadline?: ScheduleDeadline | undefined;
}

// A retained terminal handle must not keep external authorities or callbacks alive.
interface LifetimeBinding {
  readonly controller: Cancellation;
  readonly shutdownDeadline: ScheduleDeadline | undefined;
  readonly root: Lifetime;
  readonly parent: Lifetime | undefined;
  readonly report: (error: unknown) => void;
  readonly joinedFailure: LifetimeOptions['joinedFailure'];
  readonly unjoinedFailure: LifetimeOptions['unjoinedFailure'];
  readonly changed: (() => void) | undefined;
}

const empty = Object.freeze([]);

// Releasing an entry can remove other entries. Visit the original registrations in reverse order.
function reverseSnapshot<T>(entries: ReadonlySet<T> | undefined): readonly T[] {
  return entries?.size ? [...entries].reverse() : empty;
}

export class Lifetime {
  // A scope can outlive every public handle while its work is still active.
  static readonly #contexts = new WeakMap<LifetimeContext, Lifetime>();
  readonly #label: string;
  #retiredSignal: CancellationSignal | undefined;
  #published = false;
  #cachedSnapshot: LifetimeSnapshot | undefined;
  #childSnapshots: LifetimeSnapshot['children'] | undefined;
  #unresolved: LifetimeSnapshot['unresolved'] | undefined = empty;
  #children: Set<Lifetime> | undefined;
  #cleanups: Set<CleanupRecord> | undefined;
  #interrupts: Set<CleanupRecord> | undefined;
  #publications: Set<PublicationRecord> | undefined;
  #tasks: Set<Promise<void>> | undefined;
  #acquisitions: Set<Promise<void>> | undefined;
  #foreground = 0;
  #drained: (() => void) | undefined;
  #settlement: PromiseWithResolvers<ReleaseOutcome> | undefined;
  #binding: LifetimeBinding | undefined;
  #operations: { targets: WeakMap<() => object, object> | undefined } | undefined;
  #phase: LifetimePhase = 'active';
  #sequence = 0;
  #completion: Promise<ReleaseOutcome> | undefined;
  #receipt: Promise<void> | undefined;
  #deadlineFailure: ReleaseFailure | undefined;

  constructor(options: LifetimeOptions, parent?: Lifetime) {
    assertTrimmedText(options.label, 'Lifetime label');
    this.#label = options.label;
    this.#binding = {
      controller: new Cancellation(),
      root: parent ? parent.#root : this,
      parent,
      report: options.report,
      joinedFailure: options.joinedFailure,
      unjoinedFailure: options.unjoinedFailure,
      changed: options.changed,
      shutdownDeadline: options.shutdownDeadline,
    };
  }

  createContext(): LifetimeContext {
    return this.#context({});
  }

  get #root(): Lifetime {
    return this.#binding?.root ?? this;
  }

  #context<Rights extends object>(rights: Rights): LifetimeContext & Rights {
    const lifetime = this;
    const handle = Object.freeze({
      ...rights,
      get signal() {
        return lifetime.signal;
      },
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
    this.#requireActive();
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
    this.#requireActive();
    if (context === undefined) return this;
    // An Instance issues both operation scopes from its root. A child keeps that root
    // for its entire live generation, regardless of nesting depth.
    const owner = Lifetime.#contexts.get(context);
    if (!owner || owner.#root !== this)
      throw new TypeError('Lifetime owner must belong to the current scope tree');
    owner.#requireActive();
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
    if (this.#binding) return this.#binding.controller.signal;
    if (!this.#retiredSignal) {
      const retired = new Cancellation();
      retired.abort(createDisposalReason());
      this.#retiredSignal = retired.signal;
    }
    return this.#retiredSignal;
  }
  get phase() {
    return this.#phase;
  }
  // Dependents can join before shutdown starts. A deadline only ends the caller's wait.
  get #join() {
    return (this.#settlement ??= Promise.withResolvers<ReleaseOutcome>());
  }
  get settled() {
    return this.#join.promise;
  }
  get acceptsWork() {
    return this.#phase === 'active';
  }
  get published() {
    return this.#root.#published;
  }
  get busy(): boolean {
    for (const scope of this.#tree()) if (scope.#foreground > 0) return true;
    return false;
  }

  snapshot(): LifetimeSnapshot {
    if (this.#cachedSnapshot) return this.#cachedSnapshot;
    const pending: Lifetime[] = [this];
    for (const scope of pending) {
      if (scope.#childSnapshots || !scope.#children) continue;
      for (const child of scope.#children) if (!child.#cachedSnapshot) pending.push(child);
    }
    for (const scope of pending.reverse()) {
      const children = (scope.#childSnapshots ??= scope.#children?.size
        ? Object.freeze(Array.from(scope.#children, (child) => child.#cachedSnapshot!))
        : empty);
      scope.#cachedSnapshot = Object.freeze({
        label: scope.#label,
        phase: scope.#phase,
        cleanups: scope.#cleanups?.size ?? 0,
        interrupts: scope.#interrupts?.size ?? 0,
        tasks: scope.#tasks?.size ?? 0,
        acquisitions: scope.#acquisitions?.size ?? 0,
        publications: scope.#publications?.size ?? 0,
        foreground: scope.#foreground,
        unresolved: (scope.#unresolved ??= scope.#projectUnresolved()),
        children,
      });
    }
    return this.#cachedSnapshot!;
  }

  #projectUnresolved(): LifetimeSnapshot['unresolved'] {
    const unresolved: UnresolvedObligation[] = [];
    const add = (
      id: number,
      kind: Exclude<ObligationKind, 'shutdown'>,
      error: ErrorSnapshot | undefined,
    ) => {
      if (error) unresolved.push(Object.freeze({ id, kind, error }));
    };
    for (const record of this.#cleanups ?? empty)
      add(record.id, record.kind, record.failure?.snapshot);
    for (const record of this.#interrupts ?? empty)
      add(record.id, record.kind, record.failure?.snapshot);
    for (const record of this.#publications ?? empty)
      add(record.id, 'publication', record.failure?.snapshot);
    if (this.#deadlineFailure?.snapshot) {
      unresolved.push(Object.freeze({ kind: 'shutdown', error: this.#deadlineFailure.snapshot }));
    }
    return Object.freeze(unresolved);
  }

  use<T extends Resource>(resource: T): T {
    this.#requireActive();
    this.#adopt(resource);
    return resource;
  }

  #adopt(resource: Resource) {
    return this.#own(claimResource(resource), 'cleanup');
  }

  defer(cleanup: Cleanup): AsyncDisposable {
    this.#requireActive();
    if (typeof cleanup !== 'function') throw new TypeError('Cleanup must be a function');
    const record = this.#own(cleanup, 'cleanup');
    return markControlHandle(Object.freeze({ [Symbol.asyncDispose]: () => record.dispose() }));
  }

  // Admission precedes acquiring the reference the cleanup releases.
  registerSynchronousCleanup(acquire: () => Cleanup): Disposable {
    this.#requireActive();
    const record = this.#own(acquire(), 'cleanup', 'synchronous');
    return markControlHandle(
      Object.freeze({ [Symbol.dispose]: () => record.disposeSynchronously() }),
    );
  }

  interrupt(callback: Cleanup): Disposable {
    this.#requireActive();
    if (typeof callback !== 'function') throw new TypeError('Interrupt must be a function');
    const record = this.#own(callback, 'interrupt');
    return markControlHandle(Object.freeze({ [Symbol.dispose]: () => record.forget() }));
  }

  child(label: string): ChildLifetime {
    const binding = this.#requireActive();
    const child = new Lifetime({ label, ...binding }, this);
    (this.#children ??= new Set()).add(child);
    this.#childrenChanged();
    // Native await using on Node 24.22.2 rejects a bound disposal method.
    const handle = child.#context({ [Symbol.asyncDispose]: () => child.stop() });
    return handle;
  }

  spawn<T>(task: BackgroundTask<T>): Task<Awaited<T>> {
    return this.#startTask(task, (error) => this.#reportError(error)).control();
  }

  // The caller owns the operation's receipt. Shutdown owns only its settlement.
  track<P extends Promise<unknown>>(start: (signal: CancellationSignal) => P): P {
    const tasks = this.#admitTask(start);
    const signal = this.signal;
    const completion = Promise.withResolvers<void>();
    tasks.add(completion.promise);
    const settle = () => {
      tasks.delete(completion.promise);
      completion.resolve();
      this.#changed();
    };
    try {
      this.#changed();
      const original = start(signal);
      onPromiseSettlement(original, settle, settle);
      return original;
    } catch (error) {
      settle();
      throw error;
    }
  }

  // The caller receives the failure, so it is not also sent to the error reporter. Its signal
  // cancels only this work; shutdown still cancels and joins it.
  run<T>(task: BackgroundTask<T>, signal?: CancellationSignal): Promise<Awaited<T>> {
    try {
      if (signal !== undefined) requireCancellationSignal(signal).throwIfAborted();
      return this.#startTask(task, undefined, signal).result;
    } catch (error) {
      return Promise.reject(error);
    }
  }

  #admitTask(task: unknown) {
    this.#requireActive();
    if (typeof task !== 'function') throw new TypeError('Task must be a function');
    return (this.#tasks ??= new Set());
  }

  #startTask<T>(
    task: BackgroundTask<T>,
    report: ((error: unknown) => void) | undefined,
    caller?: CancellationSignal,
  ): TaskRecord<T> {
    const tasks = this.#admitTask(task);
    const record: TaskRecord<T> = new TaskRecord(task, this.signal, caller, report, () => {
      tasks.delete(record.settled);
      this.#changed();
    });
    tasks.add(record.settled);
    this.#changed();
    return record;
  }

  acquire<T>(factory: (signal: CancellationSignal) => AcquisitionResult<T>): Promise<Awaited<T>> {
    this.#requireActive();
    if (typeof factory !== 'function') throw new TypeError('Acquisition must be a function');
    const acquisitions = (this.#acquisitions ??= new Set());
    const completion = runDeferred<T>(() => factory(this.signal)).then(
      async (resource): Promise<Awaited<T>> => {
        const record = this.#adopt(resource as Resource);
        // Sealing closes ingress while consumers can still depend on already admitted acquisitions.
        if (this.signal.aborted) {
          const reason: unknown = this.signal.reason;
          await record.dispose();
          throw reason;
        }
        return resource;
      },
    );
    const detach = () => {
      acquisitions.delete(join);
      this.#changed();
    };
    // Shutdown joins its own settlement reaction, never an application-overridable result.
    const join = completion.then(detach, detach);
    acquisitions.add(join);
    this.#changed();
    return completion;
  }

  stage<T extends Publication>(create: (withdraw: () => void) => T): T['handle'] {
    this.#requireActive();
    const publications = (this.#publications ??= new Set());
    const record: PublicationRecord<T['handle']> = new PublicationRecord(++this.#sequence, create, {
      detach: () => publications.delete(record),
      changed: () => this.#changed(),
      releaseFailed: this.#releaseFailed,
      failureRecorded: this.#failureRecorded,
    });
    publications.add(record);
    markControlHandle(record.handle);
    batchSnapshotNotifications(() => {
      this.#changed();
      if (this.published) record.publish();
    });
    return record.handle;
  }

  async borrow<T>(callback: () => Awaitable<T>): Promise<Awaited<T>> {
    this.#requireActive();
    if (typeof callback !== 'function') throw new TypeError('Borrow callback must be a function');
    const release = this.#hold();
    try {
      this.#changed();
      return await callback();
    } finally {
      release();
    }
  }

  borrowSync<T>(callback: () => T): T {
    const { report } = this.#requireActive();
    const release = this.#hold();
    let pending = false;
    try {
      this.#changed();
      const result = callback();
      // A contract error cannot stop work that already has access to the provider.
      pending = observeCompletion(result, release, (error) => {
        release();
        report(error);
      });
      if (pending) throw new TypeError('Borrow callback must be synchronous');
      return result;
    } finally {
      if (!pending) release();
    }
  }

  // A lease is the foreground obligation of a borrow whose holder, not a callback, decides its end.
  // Shutdown can withdraw and cancel first. Cleanup joins the borrow until the holder releases it.
  tryLease<Entry, T>({ entry, value }: { readonly entry: Entry; readonly value: T }) {
    if (!this.acceptsWork) return undefined;
    let binding: { readonly value: T; readonly release: () => void } | undefined = {
      value,
      release: this.#hold(),
    };
    const handle = Object.freeze({
      entry,
      get value() {
        if (!binding) throw new DougongError(lifetimeDisposedCode, 'Lease has been released');
        return binding.value;
      },
      [Symbol.dispose]() {
        const current = binding;
        if (!current) return;
        // Releasing the hold can synchronously notify diagnostics.
        binding = undefined;
        current.release();
      },
    });
    this.#changed();
    return markControlHandle(handle);
  }

  #hold(): () => void {
    this.#foreground++;
    return () => {
      if (--this.#foreground === 0) {
        this.#drained?.();
        this.#drained = undefined;
      }
      this.#changed();
    };
  }

  #seal() {
    if (this.#phase !== 'active') return;
    this.#phase = 'sealed';
    this.#invalidateSnapshot();
  }

  block() {
    for (const scope of this.#tree()) scope.#seal();
  }

  // An abort listener can enter any peer in the same unpublished layer.
  static cancelPreparation(roots: readonly Lifetime[], reason: unknown) {
    const sources: Cancellation[] = [];
    for (const root of roots) {
      for (const scope of root.#tree()) {
        // An independent shutdown or quarantine may already own this subtree.
        if (scope.#completion) continue;
        scope.#seal();
        sources.push(scope.#binding!.controller);
      }
    }
    Cancellation.abortAll(sources, reason);
  }

  publish() {
    this.#requireActive();
    this.#published = true;
    for (const scope of this.#tree()) {
      for (const record of scope.#publications ?? empty) record.publish();
    }
  }

  // A direct caller always gets the full outcome, including failures already reported to the Host.
  stop(): Promise<void> {
    const completion = this.retire();
    return (this.#receipt ??= Object.freeze(completion.then(throwReleaseFailure)));
  }

  // Stopping closes ingress even while foreground work runs; shutdown then cancels and joins it.
  retire(): Promise<ReleaseOutcome> {
    if (this.#completion) return this.#completion;
    const entering: Lifetime[] = [];
    for (const scope of this.#tree()) if (!scope.#completion) entering.push(scope);
    const errors: ReleaseFailure[] = [];
    // Reserve every real join before withdrawal or cancellation can reenter a child or its parent.
    for (let index = entering.length - 1; index >= 0; index--) {
      const scope = entering[index]!;
      scope.#beginShutdown(scope === this ? errors : []);
    }
    try {
      batchSnapshotNotifications(() => {
        for (const scope of entering) scope.#withdraw();
        this.#changed();
      });
    } catch (error) {
      errors.push(new ReleaseFailure(error));
    }
    batchSnapshotNotifications(() => {
      Cancellation.abortAll(
        entering.map((scope) => scope.#binding!.controller),
        createDisposalReason(),
      );
    });
    return this.#completion!;
  }

  #beginShutdown(errors: ReleaseFailure[]) {
    this.#phase = 'disposing';
    this.#invalidateSnapshot();
    const schedule = this.#binding!.shutdownDeadline;
    const completion = schedule && Promise.withResolvers<ReleaseOutcome>();
    const settlement = this.#join;
    this.#completion = completion?.promise ?? settlement.promise;
    if (completion) void settlement.promise.then(completion.resolve);
    // All subtree joins must exist before an application scheduler can reenter shutdown.
    void Promise.resolve()
      .then(() => {
        const disarm = schedule && completion && this.#armShutdown(schedule, completion.resolve);
        return this.#finishShutdown(errors, disarm);
      })
      .then(settlement.resolve, (error: unknown) => {
        this.#phase = 'quarantined';
        this.#changed();
        settlement.resolve(new ReleaseFailure(error));
      });
  }

  #armShutdown(schedule: ScheduleDeadline, complete: (failure: ReleaseFailure) => void) {
    const fail = (failure: unknown) => {
      this.#phase = 'quarantined';
      const { parent, unjoinedFailure } = this.#binding!;
      // Parents await actual child settlement. Only a root's deadline has a waiting Engine.
      this.#deadlineFailure = new ReleaseFailure(failure, this.#failureRecorded);
      this.#recordFailure(this.#deadlineFailure, parent && unjoinedFailure);
      if (!parent && unjoinedFailure)
        void this.settled.then((outcome) => {
          const late = outcome?.claim();
          if (late) unjoinedFailure(late);
        });
      complete(this.#deadlineFailure);
    };
    try {
      return armDeadline(schedule, () =>
        fail(
          new DougongError(
            'SHUTDOWN_TIMEOUT',
            'Lifetime shutdown did not complete before its deadline',
          ),
        ),
      );
    } catch (error) {
      fail(error);
      return undefined;
    }
  }

  async #finishShutdown(
    errors: ReleaseFailure[],
    disarm: (() => void) | undefined,
  ): Promise<ReleaseOutcome> {
    for (const record of this.#publications ?? empty) {
      if (record.failure) errors.push(record.failure);
    }
    // A child's deadline ends its caller's wait, not its use of parent-owned resources.
    const children = this.#children?.size
      ? Promise.all(Array.from(this.#children, (child) => child.settled))
      : undefined;
    if (this.#interrupts?.size) {
      // An interruption may await work unblocked by another one in the same scope.
      const interruptions = reverseSnapshot(this.#interrupts).map((record) => record.release());
      for (const failure of await Promise.all(interruptions)) if (failure) errors.push(failure);
    }
    if (this.#tasks?.size) await Promise.all(this.#tasks);
    if (this.#acquisitions?.size) await Promise.allSettled(this.#acquisitions);
    // Ingress is sealed. Only this shutdown can wait, and only the final release can wake it.
    if (this.#foreground)
      await new Promise<void>((resolve) => {
        this.#drained = resolve;
      });
    const childResults = children ? await children : empty;
    for (const failure of childResults) if (failure) errors.push(failure);
    if (!childResults.some(Boolean)) {
      for (const record of reverseSnapshot(this.#cleanups)) {
        const failure = await record.release();
        if (failure) errors.push(failure);
      }
    }
    // The wait has ended. A failed alarm release is a remaining obligation of its own.
    if (this.#deadlineFailure) {
      this.#deadlineFailure = undefined;
      this.#unresolved = undefined;
    }
    try {
      disarm?.();
    } catch (error) {
      this.#phase = 'quarantined';
      this.#deadlineFailure = new ReleaseFailure(error, this.#failureRecorded);
      this.#releaseFailed(this.#deadlineFailure);
      errors.push(this.#deadlineFailure);
    }
    // Cleanup can outlive a deadline. Revoke before observers see either terminal result.
    if (this.#operations) this.#operations.targets = undefined;
    if (errors.length) {
      this.#phase = 'quarantined';
      this.#changed();
      return ReleaseFailure.group(errors);
    }
    this.#phase = 'disposed';
    const binding = this.#binding!;
    this.#binding = undefined;
    this.#cachedSnapshot = undefined;
    if (binding.parent) {
      binding.parent.#children!.delete(this);
      binding.parent.#childrenChanged();
    } else binding.changed?.();
  }

  #withdraw() {
    for (const record of reverseSnapshot(this.#publications)) record.withdraw();
  }

  #own(cleanup: Cleanup, kind: CleanupKind, protocol: CleanupProtocol = 'asynchronous') {
    const records =
      kind === 'cleanup' ? (this.#cleanups ??= new Set()) : (this.#interrupts ??= new Set());
    const record: CleanupRecord = new CleanupRecord(++this.#sequence, kind, {
      cleanup,
      protocol,
      detach: () => {
        records.delete(record);
        this.#changed();
      },
      releaseFailed: this.#releaseFailed,
      failureRecorded: this.#failureRecorded,
    });
    records.add(record);
    this.#changed();
    return record;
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

  #childrenChanged() {
    this.#childSnapshots = undefined;
    this.#changed();
  }

  #changed() {
    this.#invalidateSnapshot();
    this.#binding?.changed?.();
  }

  #reportError(error: unknown) {
    const binding = this.#binding;
    if (binding)
      assertSynchronous(binding.report(error), 'Lifetime error reporters must be synchronous');
  }

  readonly #releaseFailed = (failure: ReleaseFailure) => {
    this.#recordFailure(
      failure,
      this.#root.#completion ? undefined : this.#binding?.unjoinedFailure,
    );
  };

  readonly #failureRecorded = () => {
    this.#unresolved = undefined;
    this.#changed();
  };

  #recordFailure(failure: ReleaseFailure, notify: LifetimeOptions['unjoinedFailure']) {
    if (notify) notify(failure.claim()!);
    else if (this.#binding?.joinedFailure) this.#binding.joinedFailure(failure);
    else failure.record();
  }

  #requireActive(): LifetimeBinding {
    const binding = this.#binding;
    if (!this.acceptsWork || !binding) {
      throw new DougongError(lifetimeDisposedCode, 'Lifetime is closed to new work');
    }
    return binding;
  }
}
