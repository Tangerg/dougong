import { armDeadline, type ScheduleDeadline } from "../primitives/deadline.js";
import {
  abortCancellations,
  createCancellation,
  requireCancellationSignal,
  type CancellationSignal,
  type CancellationSource,
} from "../primitives/cancellation.js";
import { DougongError, lifetimeDisposedCode } from "../errors/dougong-error.js";
import { RecordedFailure, type ErrorSnapshot } from "../errors/recorded-failure.js";
import { assertTrimmedText } from "../primitives/text.js";
import {
  assertSynchronous,
  observeCompletion,
  onPromiseSettlement,
  runDeferred,
} from "../primitives/async-result.js";
import { batchSnapshotNotifications } from "../observation/snapshot-view.js";
import type {
  LifetimePhase,
  LifetimeSnapshot,
  ObligationKind,
  UnresolvedObligation,
} from "./lifetime-diagnostics.js";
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
} from "./obligations.js";
import type { Awaitable, Publication, Resource } from "./resource.js";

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
  readonly unjoinedFailure?: ((error: unknown) => void) | undefined;
  readonly changed?: (() => void) | undefined;
  readonly shutdownDeadline?: ScheduleDeadline | undefined;
}

// A retained terminal handle must not keep external authorities or callbacks alive.
interface LifetimeBinding {
  readonly controller: CancellationSource;
  readonly shutdownDeadline: ScheduleDeadline | undefined;
  readonly root: Lifetime;
  readonly parent: Lifetime | undefined;
  readonly report: (error: unknown) => void;
  readonly unjoinedFailure: LifetimeOptions["unjoinedFailure"];
  readonly changed: (() => void) | undefined;
}

const empty = Object.freeze([]);

export class Lifetime {
  static readonly #contexts = new WeakMap<LifetimeContext, Lifetime>();
  readonly #label: string;
  #retiredSignal: CancellationSignal | undefined;
  #published = false;
  #cachedSnapshot: LifetimeSnapshot | undefined;
  #childSnapshots: LifetimeSnapshot["children"] | undefined = empty;
  #unresolved: LifetimeSnapshot["unresolved"] | undefined = empty;
  readonly #children = new Set<Lifetime>();
  readonly #cleanups = new Set<CleanupRecord>();
  readonly #interrupts = new Set<CleanupRecord>();
  readonly #publications = new Set<PublicationRecord>();
  readonly #tasks = new Set<Promise<void>>();
  readonly #acquisitions = new Set<Promise<void>>();
  #foreground = 0;
  #drained: (() => void) | undefined;
  readonly #settlement = Promise.withResolvers<void>();
  #binding: LifetimeBinding | undefined;
  #revocations: Array<() => void> | undefined;
  #phase: LifetimePhase = "active";
  #sequence = 0;
  #completion: Promise<void> | undefined;
  #afterEarlyRelease: { joined: unknown[]; settlement?: AggregateError } | undefined;
  #deadlineFailure: ErrorSnapshot | undefined;
  #handle: LifetimeContext | undefined;

  constructor(options: LifetimeOptions, parent?: Lifetime) {
    assertTrimmedText(options.label, "Lifetime label");
    this.#label = options.label;
    this.#binding = {
      controller: createCancellation(),
      root: parent ? parent.#root : this,
      parent,
      report: options.report,
      unjoinedFailure: options.unjoinedFailure,
      changed: options.changed,
      shutdownDeadline: options.shutdownDeadline,
    };
    Object.freeze(this.#settlement.promise);
    // A deadline may end the caller's wait before the real shutdown rejects.
    void this.#settlement.promise.catch(() => undefined);
  }

  get handle(): LifetimeContext {
    return (this.#handle ??= this.#context({}));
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
      use: <T extends Resource>(resource: T) => this.use(resource),
      defer: (cleanup: Cleanup) => this.defer(cleanup),
      child: (label: string) => this.child(label),
      spawn: <T>(task: BackgroundTask<T>) => this.spawn(task),
      track: <P extends Promise<unknown>>(start: (signal: CancellationSignal) => P) =>
        this.track(start),
      run: <T>(task: BackgroundTask<T>, signal?: CancellationSignal) => this.run(task, signal),
      acquire: <T>(factory: (signal: CancellationSignal) => AcquisitionResult<T>) =>
        this.acquire(factory),
      interrupt: (callback: Cleanup) => this.interrupt(callback),
    });
    Lifetime.#contexts.set(handle, this);
    return markControlHandle(handle);
  }

  // Internal references have no release protocol and must not count as resource obligations.
  bind<T extends object>(target: T): () => T {
    this.#requireActive();
    let binding: T | undefined = target;
    (this.#revocations ??= []).push(() => {
      binding = undefined;
    });
    return () => {
      if (!binding) throw new DougongError(lifetimeDisposedCode, "Lifetime is closed");
      return binding;
    };
  }

  resolveOwner(context?: LifetimeContext): Lifetime {
    this.#requireActive();
    if (context === undefined) return this;
    // An Instance issues both operation scopes from its root. A child keeps that root
    // for its entire live generation, regardless of nesting depth.
    const owner = Lifetime.#contexts.get(context);
    if (!owner || owner.#root !== this)
      throw new TypeError("Lifetime owner must belong to the current scope tree");
    owner.#requireActive();
    return owner;
  }

  *#tree(): IterableIterator<Lifetime> {
    const stack: Lifetime[] = [this];
    while (stack.length) {
      const scope = stack.pop()!;
      yield scope;
      if (scope.#children.size)
        for (const child of [...scope.#children].reverse()) stack.push(child);
    }
  }

  get signal() {
    if (this.#binding) return this.#binding.controller.signal;
    if (!this.#retiredSignal) {
      const retired = createCancellation();
      retired.abort(createDisposalReason());
      this.#retiredSignal = retired.signal;
    }
    return this.#retiredSignal;
  }
  get phase() {
    return this.#phase;
  }
  get settled() {
    return this.#settlement.promise;
  }
  get acceptsWork() {
    return this.#phase === "active";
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
      if (scope.#childSnapshots) continue;
      for (const child of scope.#children) if (!child.#cachedSnapshot) pending.push(child);
    }
    for (const scope of pending.reverse()) {
      const children = (scope.#childSnapshots ??= Object.freeze(
        Array.from(scope.#children, (child) => child.#cachedSnapshot!),
      ));
      scope.#cachedSnapshot = Object.freeze({
        label: scope.#label,
        phase: scope.#phase,
        cleanups: scope.#cleanups.size,
        interrupts: scope.#interrupts.size,
        tasks: scope.#tasks.size,
        acquisitions: scope.#acquisitions.size,
        publications: scope.#publications.size,
        foreground: scope.#foreground,
        unresolved: (scope.#unresolved ??= scope.#projectUnresolved()),
        children,
      });
    }
    return this.#cachedSnapshot!;
  }

  #projectUnresolved(): LifetimeSnapshot["unresolved"] {
    const unresolved: UnresolvedObligation[] = [];
    const add = (
      id: number,
      kind: Exclude<ObligationKind, "shutdown">,
      error: ErrorSnapshot | undefined,
    ) => {
      if (error) unresolved.push(Object.freeze({ id, kind, error }));
    };
    for (const record of this.#cleanups) add(record.id, record.kind, record.failure?.snapshot);
    for (const record of this.#interrupts) add(record.id, record.kind, record.failure?.snapshot);
    for (const record of this.#publications)
      add(record.id, "publication", record.failure?.snapshot);
    if (this.#deadlineFailure) {
      unresolved.push(Object.freeze({ kind: "shutdown", error: this.#deadlineFailure }));
    }
    return Object.freeze(unresolved);
  }

  use<T extends Resource>(resource: T): T {
    this.#requireActive();
    this.#adopt(resource);
    return resource;
  }

  #adopt(resource: Resource) {
    return this.#own(claimResource(resource), "cleanup");
  }

  defer(cleanup: Cleanup): AsyncDisposable {
    this.#requireActive();
    if (typeof cleanup !== "function") throw new TypeError("Cleanup must be a function");
    const record = this.#own(cleanup, "cleanup");
    return markControlHandle(Object.freeze({ [Symbol.asyncDispose]: () => record.dispose() }));
  }

  // Admission precedes acquiring the reference the cleanup releases.
  registerSynchronousCleanup(acquire: () => Cleanup): Disposable {
    this.#requireActive();
    const record = this.#own(acquire(), "cleanup", "synchronous");
    return markControlHandle(
      Object.freeze({ [Symbol.dispose]: () => record.disposeSynchronously() }),
    );
  }

  interrupt(callback: Cleanup): Disposable {
    this.#requireActive();
    if (typeof callback !== "function") throw new TypeError("Interrupt must be a function");
    const record = this.#own(callback, "interrupt");
    return markControlHandle(Object.freeze({ [Symbol.dispose]: () => record.forget() }));
  }

  child(label: string): ChildLifetime {
    const binding = this.#requireActive();
    const child = new Lifetime({ label, ...binding }, this);
    this.#children.add(child);
    this.#childrenChanged();
    const handle = child.#context({ [Symbol.asyncDispose]: () => child.stop() });
    child.#handle = handle;
    return handle;
  }

  spawn<T>(task: BackgroundTask<T>): Task<Awaited<T>> {
    return this.#startTask(task, (error) => this.#reportError(error)).handle;
  }

  // The caller owns the operation's receipt. Shutdown owns only its settlement.
  track<P extends Promise<unknown>>(start: (signal: CancellationSignal) => P): P {
    this.#requireActive();
    const completion = Promise.withResolvers<void>();
    this.#tasks.add(completion.promise);
    const settle = () => {
      this.#tasks.delete(completion.promise);
      completion.resolve();
      this.#changed();
    };
    try {
      this.#changed();
      const original = start(this.signal);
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
      return this.#startTask(task, undefined, signal).handle.result;
    } catch (error) {
      return Promise.reject(error);
    }
  }

  #startTask<T>(
    task: BackgroundTask<T>,
    report: ((error: unknown) => void) | undefined,
    caller?: CancellationSignal,
  ): TaskRecord<T> {
    this.#requireActive();
    if (typeof task !== "function") throw new TypeError("Task must be a function");
    const record: TaskRecord<T> = new TaskRecord(task, this.signal, caller, report, () => {
      this.#tasks.delete(record.settled);
      this.#changed();
    });
    this.#tasks.add(record.settled);
    markControlHandle(record.handle);
    this.#changed();
    return record;
  }

  acquire<T>(factory: (signal: CancellationSignal) => AcquisitionResult<T>): Promise<Awaited<T>> {
    this.#requireActive();
    if (typeof factory !== "function") throw new TypeError("Acquisition must be a function");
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
      this.#acquisitions.delete(join);
      this.#changed();
    };
    // Shutdown joins its own settlement reaction, never an application-overridable result.
    const join = completion.then(detach, detach);
    this.#acquisitions.add(join);
    this.#changed();
    return completion;
  }

  stage<T extends Publication>(create: (withdraw: () => void) => T): T["handle"] {
    this.#requireActive();
    const record: PublicationRecord<T["handle"]> = new PublicationRecord(++this.#sequence, create, {
      detach: () => this.#publications.delete(record),
      changed: () => this.#changed(),
      releaseFailed: (error) => this.#releaseFailed(error),
    });
    this.#publications.add(record);
    markControlHandle(record.handle);
    batchSnapshotNotifications(() => {
      this.#changed();
      if (this.published) record.publish();
    });
    return record.handle;
  }

  async borrow<T>(callback: () => Awaitable<T>): Promise<Awaited<T>> {
    this.#requireActive();
    if (typeof callback !== "function") throw new TypeError("Borrow callback must be a function");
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
      if (pending) throw new TypeError("Borrow callback must be synchronous");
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
        if (!binding) throw new DougongError(lifetimeDisposedCode, "Lease has been released");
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
    if (this.#phase !== "active") return;
    this.#phase = "sealed";
    this.#invalidateSnapshot();
  }

  block() {
    for (const scope of this.#tree()) scope.#seal();
  }

  // An abort listener can enter any peer in the same unpublished layer.
  static cancelPreparation(roots: readonly Lifetime[], reason: unknown) {
    const sources: CancellationSource[] = [];
    for (const root of roots) {
      for (const scope of root.#tree()) {
        // An independent shutdown or quarantine may already own this subtree.
        if (scope.#completion) continue;
        scope.#seal();
        sources.push(scope.#binding!.controller);
      }
    }
    abortCancellations(sources, reason);
  }

  publish() {
    this.#requireActive();
    this.#published = true;
    for (const scope of this.#tree()) {
      for (const record of scope.#publications) record.publish();
    }
  }

  // Stopping closes ingress even while foreground work runs; shutdown then cancels and joins it.
  stop(): Promise<void> {
    if (this.#completion) return this.#completion;
    const entering: Lifetime[] = [];
    for (const scope of this.#tree()) if (!scope.#completion) entering.push(scope);
    const errors: unknown[] = [];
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
      this.#root.#afterEarlyRelease?.joined.push(error);
      errors.push(error);
    }
    batchSnapshotNotifications(() => {
      abortCancellations(
        entering.map((scope) => scope.#binding!.controller),
        createDisposalReason(),
      );
    });
    return this.#completion!;
  }

  #beginShutdown(errors: unknown[]) {
    this.#phase = "disposing";
    this.#invalidateSnapshot();
    const schedule = this.#binding!.shutdownDeadline;
    const completion = schedule && Promise.withResolvers<void>();
    this.#completion = completion ? Object.freeze(completion.promise) : this.settled;
    if (completion) {
      // A child deadline can expire without a direct caller waiting on its receipt.
      void completion.promise.catch(() => undefined);
      void this.settled.then(completion.resolve, completion.reject);
    }
    // All subtree joins must exist before an application scheduler can reenter shutdown.
    void Promise.resolve()
      .then(() => {
        const disarm = schedule && completion && this.#armShutdown(schedule, completion.reject);
        return this.#finishShutdown(errors, disarm);
      })
      .then(this.#settlement.resolve, this.#settlement.reject);
  }

  #armShutdown(schedule: ScheduleDeadline, reject: (error: unknown) => void) {
    const fail = (failure: unknown) => {
      this.#phase = "quarantined";
      this.#deadlineFailure = RecordedFailure.capture(failure);
      this.#unresolved = undefined;
      const { parent, unjoinedFailure } = this.#binding!;
      batchSnapshotNotifications(() => {
        this.#changed();
        // Engine awaits the root's deadline. Parents await actual child settlement,
        // so a child's deadline has no other route to the Engine.
        if (parent) unjoinedFailure?.(failure);
        else if (unjoinedFailure)
          void this.settled.catch((error: unknown) => {
            const late = this.takeShutdownFailure(error);
            if (late) unjoinedFailure(late.reason);
          });
      });
      reject(failure);
    };
    try {
      return armDeadline(schedule, () =>
        fail(
          new DougongError(
            "SHUTDOWN_TIMEOUT",
            "Lifetime shutdown did not complete before its deadline",
          ),
        ),
      );
    } catch (error) {
      fail(error);
      return undefined;
    }
  }

  async #finishShutdown(errors: unknown[], disarm: (() => void) | undefined) {
    for (const record of this.#publications) {
      if (record.failure) errors.push(record.failure.reason);
    }
    // A child's deadline ends its caller's wait, not its use of parent-owned resources.
    const children = this.#children.size
      ? Promise.allSettled(Array.from(this.#children, (child) => child.settled))
      : undefined;
    if (this.#interrupts.size) {
      // An interruption may await work unblocked by another one in the same scope.
      const interruptions = [...this.#interrupts].reverse().map((record) => record.dispose());
      for (const result of await Promise.allSettled(interruptions)) {
        if (result.status === "rejected") errors.push(result.reason);
      }
    }
    if (this.#tasks.size) await Promise.all(this.#tasks);
    if (this.#acquisitions.size) await Promise.allSettled(this.#acquisitions);
    // Ingress is sealed. Only this shutdown can wait, and only the final release can wake it.
    if (this.#foreground)
      await new Promise<void>((resolve) => {
        this.#drained = resolve;
      });
    const childResults = children ? await children : [];
    for (const result of childResults) if (result.status === "rejected") errors.push(result.reason);
    if (childResults.every((result) => result.status === "fulfilled")) {
      for (const record of [...this.#cleanups].reverse()) {
        try {
          await record.dispose();
        } catch (error) {
          errors.push(error);
        }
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
      this.#phase = "quarantined";
      this.#deadlineFailure = RecordedFailure.capture(error);
      this.#releaseFailed(error);
      errors.push(error);
    }
    // Cleanup can outlive a deadline. Revoke before observers see either terminal result.
    for (const revoke of this.#revocations ?? empty) revoke();
    this.#revocations = undefined;
    if (errors.length) {
      this.#phase = "quarantined";
      this.#changed();
      const settlement = new AggregateError(errors, "Lifetime has unresolved cleanup obligations");
      if (this.#afterEarlyRelease) this.#afterEarlyRelease.settlement = settlement;
      throw settlement;
    }
    this.#phase = "disposed";
    const binding = this.#binding!;
    this.#binding = undefined;
    this.#cachedSnapshot = undefined;
    if (binding.parent) {
      binding.parent.#children.delete(this);
      binding.parent.#childrenChanged();
    } else binding.changed?.();
  }

  #withdraw() {
    for (const record of [...this.#publications].reverse()) record.withdraw();
  }

  #own(cleanup: Cleanup, kind: CleanupKind, protocol: CleanupProtocol = "asynchronous") {
    const records = kind === "cleanup" ? this.#cleanups : this.#interrupts;
    const record: CleanupRecord = new CleanupRecord(++this.#sequence, kind, {
      cleanup,
      protocol,
      detach: () => {
        records.delete(record);
        this.#changed();
      },
      releaseFailed: (error) => this.#releaseFailed(error),
      changed: () => this.#changed(),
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
      assertSynchronous(binding.report(error), "Lifetime error reporters must be synchronous");
  }

  #releaseFailed(error: unknown) {
    this.#unresolved = undefined;
    this.#invalidateSnapshot();
    const root = this.#root;
    if (root.#completion) {
      root.#afterEarlyRelease?.joined.push(error);
      return;
    }
    const notify = this.#binding?.unjoinedFailure;
    if (!notify) return;
    root.#afterEarlyRelease ??= { joined: [] };
    notify(error);
  }

  // Only our own final settlement includes early releases. A deadline has a separate receipt.
  // Two callbacks can throw the same value, including undefined, so count each release at its source.
  takeShutdownFailure(reason: unknown) {
    const prior = this.#afterEarlyRelease;
    if (!prior?.settlement || prior.settlement !== reason) return { reason };
    this.#afterEarlyRelease = undefined;
    if (!prior.joined.length) return undefined;
    return { reason: new AggregateError(prior.joined, prior.settlement.message) };
  }

  #requireActive(): LifetimeBinding {
    const binding = this.#binding;
    if (!this.acceptsWork || !binding) {
      throw new DougongError(lifetimeDisposedCode, "Lifetime is closed to new work");
    }
    return binding;
  }
}
