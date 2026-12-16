// Generated from shared/runtime-primitives/notification-queue.ts.
import { assertSynchronous, type SynchronousResult } from "./async-result.js";
import { disposeSymbol } from "./disposal-runtime.js";
import { combineFailures } from "./failures.js";

interface SubscriptionBinding {
  readonly group: Subscribers;
  readonly listener: () => void;
}

class Subscription {
  #binding: SubscriptionBinding | undefined;

  constructor(binding: SubscriptionBinding) {
    this.#binding = binding;
  }

  notify() {
    const { group, listener } = this.#binding!;
    group.deliver(listener);
  }

  close() {
    const binding = this.#binding;
    this.#binding = undefined;
    binding?.group.remove(this);
  }
}

class Subscribers {
  #members: Set<Subscription> | undefined;
  readonly #pending: Set<Subscription>;
  readonly #onEmpty: (() => void) | undefined;
  #allQueued = false;

  constructor(pending: Set<Subscription>, onEmpty?: () => void) {
    this.#pending = pending;
    this.#onEmpty = onEmpty;
  }

  get members(): ReadonlySet<Subscription> | undefined {
    return this.#members;
  }

  subscribe(listener: () => void): Disposable {
    const subscription = new Subscription({ group: this, listener });
    (this.#members ??= new Set()).add(subscription);
    this.#allQueued = false;
    return Object.freeze({ [disposeSymbol]: () => subscription.close() });
  }

  // Entries stay ordered by their first invalidation, including subscriptions added mid-batch.
  // Only joining or beginning delivery can leave a live member outside the pending set.
  enqueue() {
    if (this.#allQueued || !this.#members) return;
    for (const subscription of this.#members) this.#pending.add(subscription);
    this.#allQueued = true;
  }

  deliver(listener: () => void) {
    this.#allQueued = false;
    listener();
  }

  remove(subscription: Subscription) {
    const members = this.#members!;
    members.delete(subscription);
    this.#pending.delete(subscription);
    if (!members.size) {
      this.#members = undefined;
      this.#onEmpty?.();
    }
  }
}

export class NotificationQueue {
  readonly #pending = new Set<Subscription>();
  readonly #label: string;
  #depth = 0;

  constructor(label: string) {
    this.#label = label;
  }

  subscribers(onEmpty?: () => void) {
    return new Subscribers(this.#pending, onEmpty);
  }

  flush() {
    if (this.#depth || !this.#pending.size) return;
    this.#depth++;
    const errors: unknown[] = [];
    try {
      // Deleting before a call lets reentrant writes append a fresh turn in insertion order.
      for (const subscription of this.#pending) {
        this.#pending.delete(subscription);
        try {
          subscription.notify();
        } catch (error) {
          errors.push(error);
        }
      }
    } finally {
      this.#depth--;
    }
    if (errors.length) throw combineFailures(errors, `${this.#label} subscribers failed`);
  }

  batch<T>(operation: () => SynchronousResult<T>): T {
    this.#depth++;
    let value: T;
    try {
      value = operation();
      assertSynchronous(value, `${this.#label} batches must be synchronous`);
    } catch (operationError) {
      try {
        this.#finishBatch();
      } catch (publicationError) {
        throw new AggregateError([operationError, publicationError], `${this.#label} batch failed`);
      }
      throw operationError;
    }
    this.#finishBatch();
    return value;
  }

  #finishBatch() {
    this.#depth--;
    this.flush();
  }
}
