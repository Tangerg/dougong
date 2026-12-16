// Generated from shared/runtime-primitives/notification-queue.ts.
import { assertSynchronous, type SynchronousResult } from "./async-result.js";
import { disposeSymbol } from "./disposal-runtime.js";
import { combineFailures } from "./failures.js";

interface SubscriptionBinding {
  readonly group: SubscriptionGroup;
  readonly listener: () => void;
}

class Subscription {
  previous: Subscription | undefined;
  next: Subscription | undefined;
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

export interface Subscribers {
  readonly members: Iterable<Pick<Subscription, "close">>;
  subscribe(listener: () => void): Disposable;
  enqueue(): void;
}

class SubscriptionGroup implements Subscribers {
  readonly members = new Set<Subscription>();
  readonly #queue: NotificationQueue;
  readonly #onEmpty: () => void;
  #allQueued = false;

  constructor(queue: NotificationQueue, onEmpty: () => void) {
    this.#queue = queue;
    this.#onEmpty = onEmpty;
  }

  subscribe(listener: () => void): Disposable {
    const subscription = new Subscription({ group: this, listener });
    this.members.add(subscription);
    this.#allQueued = false;
    return Object.freeze({ [disposeSymbol]: () => subscription.close() });
  }

  // Entries stay ordered by their first invalidation, including subscriptions added mid-batch.
  // Only joining or beginning delivery can leave a live member outside the queue.
  enqueue() {
    if (this.#allQueued) return;
    for (const subscription of this.members) this.#queue.enqueue(subscription);
    this.#allQueued = true;
  }

  deliver(listener: () => void) {
    this.#allQueued = false;
    listener();
  }

  remove(subscription: Subscription) {
    this.members.delete(subscription);
    this.#queue.remove(subscription);
    if (!this.members.size) this.#onEmpty();
  }
}

interface Commit {
  commit(): void;
}

export class NotificationQueue<Pending extends Commit = Commit> {
  pending: Pending | undefined;
  #first: Subscription | undefined;
  #last: Subscription | undefined;
  readonly #label: string;
  #depth = 0;

  constructor(label: string) {
    this.#label = label;
  }

  get batching() {
    return this.#depth !== 0;
  }

  subscribers(onEmpty: () => void): Subscribers {
    return new SubscriptionGroup(this, onEmpty);
  }

  // A subscription belongs to one queue. Its position also tells us whether it
  // already has a turn, and disposal can unlink it without scanning other listeners.
  enqueue(subscription: Subscription) {
    if (subscription.next || this.#last === subscription) return;
    if (this.#last) {
      subscription.previous = this.#last;
      this.#last.next = subscription;
    } else this.#first = subscription;
    this.#last = subscription;
  }

  remove(subscription: Subscription) {
    const { previous, next } = subscription;
    if (previous) {
      previous.next = next;
      subscription.previous = undefined;
    } else if (this.#first === subscription) this.#first = next;
    else return;
    if (next) {
      next.previous = previous;
      subscription.next = undefined;
    } else this.#last = previous;
  }

  flush() {
    if (this.batching) return;
    this.#depth++;
    let errors: unknown[] | undefined;
    try {
      do {
        // Keep the boundary closed if a calculation itself enters a batch.
        if (this.pending) {
          this.pending.commit();
          this.pending = undefined;
        }
        // Finish this snapshot before committing writes made by its listeners.
        while (this.#first) {
          const subscription = this.#first;
          this.remove(subscription);
          try {
            subscription.notify();
          } catch (error) {
            (errors ??= []).push(error);
          }
        }
      } while (this.pending);
    } finally {
      this.#depth--;
    }
    if (errors) throw combineFailures(errors, `${this.#label} subscribers failed`);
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
