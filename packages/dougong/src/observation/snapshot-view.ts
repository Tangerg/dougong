import { disposeSymbol } from "../primitives/disposal-runtime.js";
import { assertSynchronous, type SynchronousResult } from "../primitives/async-result.js";
import {
  NotificationQueue,
  type NotificationSubscription,
} from "../primitives/notification-queue.js";
import { RecordedFailure } from "../errors/recorded-failure.js";
import type { Readable } from "../primitives/readable.js";

// Asynchronous snapshot subscribers could resume against a state newer than the notification they received.
export interface SnapshotView<T> {
  readonly get: Readable<T>["get"];
  readonly subscribe: Readable<T>["subscribe"];
}

// Invalidation is observable before queued notifications, even when the snapshot has never been read.
export interface VersionedSnapshotView<T> extends SnapshotView<T> {
  readonly version: () => number;
}

type SnapshotErrorReporter = (error: unknown) => SynchronousResult<void>;

// One queue keeps related snapshots atomic across every publisher.
const snapshotNotifications = new NotificationQueue("Snapshot notification");

export function batchSnapshotNotifications<Result>(operation: () => SynchronousResult<Result>) {
  snapshotNotifications.batch<Result>(operation);
}

interface SnapshotBinding<T> {
  // Only the publisher supplies this argument, always from its own cache.
  read(previous: T | undefined): T;
  readonly report: SnapshotErrorReporter;
}

type SnapshotResult<T> =
  | { readonly version: number; readonly value: T }
  | { readonly version: undefined; readonly error: RecordedFailure };

export class SnapshotPublisher<T> implements Disposable {
  readonly #subscriptions = new Set<NotificationSubscription>();
  #binding: SnapshotBinding<T> | undefined;
  #snapshot: SnapshotResult<T>;
  #version = 0;
  #reading = false;

  constructor(read: (previous: T | undefined) => T, report: SnapshotErrorReporter) {
    if (typeof read !== "function") throw new TypeError("Snapshot reader must be a function");
    if (typeof report !== "function") {
      throw new TypeError("Snapshot error reporter must be a function");
    }
    this.#binding = { read, report };
    this.#snapshot = { version: 0, value: read(undefined) };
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
    for (const subscription of this.#subscriptions) subscription.enqueue();
    snapshotNotifications.flush();
  }

  [disposeSymbol]() {
    const binding = this.#binding;
    if (!binding) return;
    if (this.#reading) {
      throw new TypeError("Cannot dispose a snapshot publisher while its reader is running");
    }
    this.#binding = undefined;
    try {
      // Seal the final read before detaching so retained views cannot present stale data as success.
      this.#materialize(binding.read);
    } finally {
      for (const subscription of this.#subscriptions) subscription.close();
    }
  }

  #get() {
    if (this.#reading) throw new TypeError("Circular snapshot read");
    if (this.#binding) this.#materialize(this.#binding.read);
    const snapshot = this.#snapshot;
    if (snapshot.version === undefined) throw snapshot.error;
    return snapshot.value;
  }

  #subscribe(listener: () => void): Disposable {
    if (typeof listener !== "function") throw new TypeError("Subscriber must be a function");
    const { report } = this.#requireActive();

    return snapshotNotifications.subscribe(this.#subscriptions, () =>
      notifySnapshotSubscriber(listener, report),
    );
  }

  #materialize(read: SnapshotBinding<T>["read"]) {
    const previous = this.#snapshot;
    const version = this.#version;
    if (previous.version === undefined || previous.version === version) return;
    batchSnapshotNotifications(() => {
      // A read can invalidate its own publisher. Its result belongs to the version it started with.
      this.#reading = true;
      try {
        this.#snapshot = { version, value: read(previous.value) };
      } catch (error) {
        if (!this.#binding) {
          // A terminal read cannot retain an obsolete successful value after its final read failed.
          this.#snapshot = { version: undefined, error: new RecordedFailure(error) };
        }
        throw error;
      } finally {
        this.#reading = false;
      }
    });
  }

  #requireActive() {
    const binding = this.#binding;
    if (!binding) throw new TypeError("Snapshot publisher is disposed");
    return binding;
  }
}

function notifySnapshotSubscriber(listener: () => void, report: SnapshotErrorReporter) {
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
