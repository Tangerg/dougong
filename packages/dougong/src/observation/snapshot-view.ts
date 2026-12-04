import { disposeSymbol } from "../primitives/disposal-runtime.js";
import { assertSynchronous, type SynchronousResult } from "../primitives/async-result.js";
import { RecordedFailure } from "../errors/recorded-failure.js";

// Asynchronous snapshot subscribers could resume against a state newer than the notification they received.
export interface SnapshotView<T> {
  readonly get: () => T;
  readonly subscribe: <Result>(listener: () => SynchronousResult<Result>) => Disposable;
}

// Invalidation is observable before queued notifications, even when the snapshot has never been read.
export interface VersionedSnapshotView<T> extends SnapshotView<T> {
  readonly version: () => number;
}

type SnapshotErrorReporter = (error: unknown) => SynchronousResult<void>;

class SnapshotNotificationQueue {
  readonly #pending = new Set<SnapshotSubscription>();
  #batchDepth = 0;
  #flushing = false;

  batch<Result>(operation: () => SynchronousResult<Result>) {
    this.#batchDepth++;
    try {
      assertSynchronous(operation(), "Snapshot notification batches must be synchronous");
    } finally {
      this.#batchDepth--;
      if (!this.#batchDepth) this.#flush();
    }
  }

  enqueue(subscriptions: ReadonlySet<SnapshotSubscription>) {
    for (const subscription of subscriptions) this.#pending.add(subscription);
    if (!this.#batchDepth) this.#flush();
  }

  cancel(subscription: SnapshotSubscription) {
    this.#pending.delete(subscription);
  }

  #flush() {
    if (this.#flushing) return;
    this.#flushing = true;
    try {
      // Set iteration also visits subscriptions enqueued by the listeners it notifies.
      for (const subscription of this.#pending) {
        this.#pending.delete(subscription);
        subscription.notify();
      }
    } finally {
      this.#flushing = false;
    }
  }
}

// One queue keeps related snapshots atomic across every publisher.
const snapshotNotifications = new SnapshotNotificationQueue();

export function batchSnapshotNotifications<Result>(operation: () => SynchronousResult<Result>) {
  snapshotNotifications.batch<Result>(operation);
}

type SnapshotPublisherState<T> =
  | {
      readonly phase: "active";
      readonly read: () => T;
      readonly report: SnapshotErrorReporter;
    }
  | { readonly phase: "disposed" };

type SnapshotResult<T> =
  | { readonly outcome: "value"; readonly value: T }
  | { readonly outcome: "error"; readonly error: RecordedFailure };

export class SnapshotPublisher<T> implements Disposable {
  readonly #subscriptions = new Set<SnapshotSubscription>();
  #state: SnapshotPublisherState<T>;
  #snapshot: SnapshotResult<T>;
  #version = 0;
  #dirty = false;
  #reading = false;

  constructor(read: (previous: T | undefined) => T, report: SnapshotErrorReporter) {
    if (typeof read !== "function") throw new TypeError("Snapshot reader must be a function");
    if (typeof report !== "function") {
      throw new TypeError("Snapshot error reporter must be a function");
    }
    this.#state = {
      phase: "active",
      read: () => read(this.#snapshot.outcome === "value" ? this.#snapshot.value : undefined),
      report,
    };
    this.#snapshot = { outcome: "value", value: read(undefined) };
    Object.freeze(this);
  }

  readonly view: VersionedSnapshotView<T> = Object.freeze({
    version: () => this.#version,
    get: () => this.#get(),
    subscribe: (listener: () => void) => this.#subscribe(listener),
  });

  invalidate() {
    this.#requireActive();
    this.#version++;
    this.#dirty = true;
    snapshotNotifications.enqueue(this.#subscriptions);
  }

  [disposeSymbol]() {
    const state = this.#state;
    if (state.phase === "disposed") return;
    if (this.#reading) {
      throw new TypeError("Cannot dispose a snapshot publisher while its reader is running");
    }
    this.#state = { phase: "disposed" };
    try {
      // Seal the final read before detaching so retained views cannot present stale data as success.
      this.#materialize(state.read);
    } finally {
      this.#dirty = false;
      for (const subscription of this.#subscriptions) subscription.close();
    }
  }

  #get() {
    if (this.#reading) throw new TypeError("Circular snapshot read");
    const state = this.#state;
    if (state.phase === "active") this.#materialize(state.read);
    const snapshot = this.#snapshot;
    if (snapshot.outcome === "error") throw snapshot.error;
    return snapshot.value;
  }

  #subscribe(listener: () => void): Disposable {
    if (typeof listener !== "function") throw new TypeError("Subscriber must be a function");
    const { report } = this.#requireActive();

    const subscription = new SnapshotSubscription(this.#subscriptions, listener, report);
    this.#subscriptions.add(subscription);
    return subscription.handle;
  }

  #materialize(read: () => T) {
    if (!this.#dirty) return;
    batchSnapshotNotifications(() => {
      // Commit the read before notification because reading another snapshot can reenter this publisher.
      this.#dirty = false;
      this.#reading = true;
      try {
        this.#snapshot = { outcome: "value", value: read() };
      } catch (error) {
        this.#dirty = true;
        if (this.#state.phase === "disposed") {
          // A terminal read cannot retain an obsolete successful value after its final read failed.
          this.#snapshot = { outcome: "error", error: new RecordedFailure(error) };
        }
        throw error;
      } finally {
        this.#reading = false;
      }
    });
  }

  #requireActive() {
    const state = this.#state;
    if (state.phase === "disposed") throw new TypeError("Snapshot publisher is disposed");
    return state;
  }
}

class SnapshotSubscription {
  #binding:
    | {
        readonly subscriptions: Set<SnapshotSubscription>;
        readonly listener: () => void;
        readonly report: SnapshotErrorReporter;
      }
    | undefined;
  readonly handle: Disposable = Object.freeze({ [disposeSymbol]: () => this.close() });

  constructor(
    subscriptions: Set<SnapshotSubscription>,
    listener: () => void,
    report: SnapshotErrorReporter,
  ) {
    this.#binding = { subscriptions, listener, report };
  }

  close() {
    const binding = this.#binding;
    if (!binding) return;
    this.#binding = undefined;
    binding.subscriptions.delete(this);
    snapshotNotifications.cancel(this);
  }

  notify() {
    // Withdrawal removes this subscription from the queue before it can take another turn.
    const { listener, report } = this.#binding!;
    try {
      assertSynchronous(listener(), "Snapshot subscribers must be synchronous");
    } catch (subscriberError) {
      try {
        assertSynchronous(report(subscriberError), "Snapshot error reporters must be synchronous");
      } catch (reporterError) {
        // A reporter's own failure surfaces independently of the operation delivering notifications.
        const failure = new AggregateError(
          [subscriberError, reporterError],
          "Snapshot error reporting failed",
        );
        queueMicrotask(() => {
          throw failure;
        });
      }
    }
  }
}
