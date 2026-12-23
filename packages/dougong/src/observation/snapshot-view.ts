import { reportUnhandledError } from '../primitives/unhandled-error.js';
import { assertSynchronous, type SynchronousResult } from '../primitives/async-result.js';
import { NotificationQueue, type Subscribers } from '../primitives/notification-queue.js';
import { SourceReader, type Outcome } from '../primitives/source-reader.js';
import { RecordedFailure } from '../errors/recorded-failure.js';
import type { Readable } from '../primitives/readable.js';

// Asynchronous snapshot subscribers could resume against a state newer than the notification they received.
export interface SnapshotView<T> {
  readonly get: Readable<T>['get'];
  readonly subscribe: Readable<T>['subscribe'];
}

type SnapshotErrorReporter = (error: unknown) => SynchronousResult<void>;

// One queue keeps related snapshots atomic across every publisher.
const snapshotNotifications = new NotificationQueue('Snapshot notification');

export function batchSnapshotNotifications<Result>(
  operation: () => SynchronousResult<Result>,
): Result {
  return snapshotNotifications.batch<Result>(operation);
}

interface SnapshotBinding<T> {
  // Only the publisher supplies this argument, always from its own cache.
  read(previous: T | undefined): T;
  readonly report: SnapshotErrorReporter;
}

export class SnapshotSubscriptions implements Disposable {
  readonly #subscribers: Subscribers;
  readonly #report: SnapshotErrorReporter;

  constructor(report: SnapshotErrorReporter, onEmpty: () => void) {
    this.#subscribers = snapshotNotifications.subscribers(onEmpty);
    this.#report = report;
  }

  subscribe(listener: () => void) {
    return this.#subscribers.subscribe(() => notifySnapshotSubscriber(listener, this.#report));
  }

  invalidate() {
    this.#subscribers.enqueue();
    snapshotNotifications.flush();
  }

  [Symbol.dispose]() {
    for (const subscription of this.#subscribers.members) subscription.close();
  }
}

export class SnapshotPublisher<T> implements Disposable {
  #subscriptions: SnapshotSubscriptions | undefined;
  #binding: SnapshotBinding<T> | undefined;
  readonly #reader = new SourceReader();
  #snapshot: Outcome<T>;

  constructor(read: (previous: T | undefined) => T, report: SnapshotErrorReporter) {
    if (typeof read !== 'function') throw new TypeError('Snapshot reader must be a function');
    if (typeof report !== 'function') {
      throw new TypeError('Snapshot error reporter must be a function');
    }
    this.#binding = { read, report };
    this.#snapshot = { outcome: 'value', value: read(undefined) };
    Object.freeze(this);
  }

  readonly view: SnapshotView<T> = Object.freeze({
    get: () => this.#get(),
    subscribe: (listener: () => void) => this.#subscribe(listener),
  });

  invalidate() {
    this.#requireActive();
    this.#reader.dirty = true;
    this.#subscriptions?.invalidate();
  }

  [Symbol.dispose]() {
    const binding = this.#binding;
    if (!binding) return;
    if (this.#reader.reading) {
      throw new TypeError('Cannot dispose a snapshot publisher while its reader is running');
    }
    this.#binding = undefined;
    try {
      // Seal the final read before detaching so retained views cannot present stale data as success.
      this.#materialize(binding.read);
    } finally {
      this.#subscriptions?.[Symbol.dispose]();
    }
  }

  #get() {
    if (this.#reader.reading) throw new TypeError('Circular snapshot read');
    if (this.#binding) this.#materialize(this.#binding.read);
    const snapshot = this.#snapshot;
    if (snapshot.outcome === 'error') throw snapshot.error;
    return snapshot.value;
  }

  #subscribe(listener: () => void): Disposable {
    if (typeof listener !== 'function') throw new TypeError('Subscriber must be a function');
    const { report } = this.#requireActive();

    this.#subscriptions ??= new SnapshotSubscriptions(report, () => {
      this.#subscriptions = undefined;
    });
    return this.#subscriptions.subscribe(listener);
  }

  #materialize(read: SnapshotBinding<T>['read']) {
    const previous = this.#snapshot;
    if (!this.#reader.dirty || previous.outcome === 'error') return;
    batchSnapshotNotifications(() => {
      const next = this.#reader.read(() => read(previous.value));
      if (next.outcome === 'error') {
        // Live views can try again. A sealed view must retain the terminal failure.
        if (this.#binding) this.#reader.dirty = true;
        else this.#snapshot = { outcome: 'error', error: new RecordedFailure(next.error) };
        throw next.error;
      }
      this.#snapshot = next;
    });
  }

  #requireActive() {
    const binding = this.#binding;
    if (!binding) throw new TypeError('Snapshot publisher is disposed');
    return binding;
  }
}

export function invokeSnapshotSubscriber(listener: () => unknown) {
  assertSynchronous(listener(), 'Snapshot subscribers must be synchronous');
}

function notifySnapshotSubscriber(listener: () => void, report: SnapshotErrorReporter) {
  try {
    invokeSnapshotSubscriber(listener);
  } catch (subscriberError) {
    try {
      assertSynchronous(report(subscriberError), 'Snapshot error reporters must be synchronous');
    } catch (reporterError) {
      // A reporter's own failure surfaces independently of the operation delivering notifications.
      const failure = new AggregateError(
        [subscriberError, reporterError],
        'Snapshot error reporting failed',
      );
      reportUnhandledError(failure);
    }
  }
}
