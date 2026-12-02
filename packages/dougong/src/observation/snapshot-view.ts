import { disposeSymbol, type Disposable } from "../contracts/resource.js";
import { assertSynchronous, type SynchronousResult } from "../primitives/async-result.js";
import { RecordedFailure } from "../contracts/recorded-failure.js";
import { combineFailures } from "../primitives/failures.js";

// Asynchronous snapshot subscribers could resume against a state newer than the notification they received.
export interface SnapshotView<T> {
  readonly get: () => T;
  readonly subscribe: <Result>(listener: () => SynchronousResult<Result>) => Disposable;
}

type SnapshotErrorReporter = (error: unknown) => SynchronousResult<void>;

interface SnapshotSubscriptionBinding {
  readonly listener: () => void;
  readonly report: SnapshotErrorReporter;
  readonly detach: (subscription: SnapshotSubscription) => void;
}

// Separate bindings let retained subscription handles release their callback and owner edges on disposal.
const snapshotSubscriptionBindings = new WeakMap<
  SnapshotSubscription,
  SnapshotSubscriptionBinding
>();

class SnapshotNotificationQueue {
  readonly #pending = new Set<SnapshotSubscription>();
  #batchDepth = 0;
  #flushing = false;

  batch<Result>(operation: () => SynchronousResult<Result>) {
    this.#batchDepth++;
    const errors: unknown[] = [];
    try {
      assertSynchronous(operation(), "Snapshot notification batches must be synchronous");
    } catch (error) {
      errors.push(error);
    } finally {
      this.#batchDepth--;
    }
    if (!this.#batchDepth) {
      try {
        this.#flush();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length) throw combineFailures(errors, "Snapshot batch failed");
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
        notifySnapshotSubscription(subscription);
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
  #dirty = false;
  #reading = false;

  constructor(read: () => T, report: SnapshotErrorReporter) {
    if (typeof read !== "function") throw new TypeError("Snapshot reader must be a function");
    if (typeof report !== "function") {
      throw new TypeError("Snapshot error reporter must be a function");
    }
    this.#state = { phase: "active", read, report };
    this.#snapshot = { outcome: "value", value: read() };
    Object.freeze(this);
  }

  readonly view: SnapshotView<T> = Object.freeze({
    get: () => this.#get(),
    subscribe: (listener: () => void) => this.#subscribe(listener),
  });

  invalidate() {
    this.#requireActive();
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
      const subscriptions = [...this.#subscriptions];
      this.#subscriptions.clear();
      for (const subscription of subscriptions) closeSnapshotSubscription(subscription);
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

    const subscription = new SnapshotSubscription(listener, report, (current) => {
      this.#subscriptions.delete(current);
    });
    this.#subscriptions.add(subscription);
    return subscription;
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

class SnapshotSubscription implements Disposable {
  constructor(
    listener: () => void,
    report: SnapshotErrorReporter,
    detach: (subscription: SnapshotSubscription) => void,
  ) {
    snapshotSubscriptionBindings.set(this, { listener, report, detach });
    Object.freeze(this);
  }

  [disposeSymbol]() {
    const binding = snapshotSubscriptionBindings.get(this);
    if (!binding) return;
    closeSnapshotSubscription(this);
    binding.detach(this);
  }
}

// A subscriber failure belongs to its publisher's reporter. A reporter is the last boundary, so its
// own failure surfaces like an event listener's, never through whichever operation delivered it.
function notifySnapshotSubscription(subscription: SnapshotSubscription) {
  const binding = snapshotSubscriptionBindings.get(subscription);
  if (!binding) return;
  // Detached calls keep the binding, which can withdraw the subscription, out of callback receivers.
  const { listener, report } = binding;
  try {
    assertSynchronous(listener(), "Snapshot subscribers must be synchronous");
  } catch (subscriberError) {
    try {
      assertSynchronous(report(subscriberError), "Snapshot error reporters must be synchronous");
    } catch (reporterError) {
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

function closeSnapshotSubscription(subscription: SnapshotSubscription) {
  snapshotNotifications.cancel(subscription);
  snapshotSubscriptionBindings.delete(subscription);
}
