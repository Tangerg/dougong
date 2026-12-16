// Generated from shared/runtime-primitives/notification-queue.ts.
import { assertSynchronous, type SynchronousResult } from "./async-result.js";
import { disposeSymbol } from "./disposal-runtime.js";
import { combineFailures } from "./failures.js";

interface SubscriptionBinding {
  readonly group: Subscribers;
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

class Subscribers {
  #members: Set<Subscription> | undefined;
  readonly #queue: NotificationQueue;
  readonly #onEmpty: (() => void) | undefined;
  #allQueued = false;

  constructor(queue: NotificationQueue, onEmpty?: () => void) {
    this.#queue = queue;
    this.#onEmpty = onEmpty;
  }

  get members(): ReadonlySet<Pick<Subscription, "close">> | undefined {
    return this.#members;
  }

  subscribe(listener: () => void): Disposable {
    const subscription = new Subscription({ group: this, listener });
    (this.#members ??= new Set()).add(subscription);
    this.#allQueued = false;
    return Object.freeze({ [disposeSymbol]: () => subscription.close() });
  }

  // Entries stay ordered by their first invalidation, including subscriptions added mid-batch.
  // Only joining or beginning delivery can leave a live member outside the queue.
  enqueue() {
    if (this.#allQueued || !this.#members) return;
    for (const subscription of this.#members) this.#queue.enqueue(subscription);
    this.#allQueued = true;
  }

  deliver(listener: () => void) {
    this.#allQueued = false;
    listener();
  }

  remove(subscription: Subscription) {
    const members = this.#members!;
    members.delete(subscription);
    this.#queue.remove(subscription);
    if (!members.size) {
      this.#members = undefined;
      this.#onEmpty?.();
    }
  }
}

interface PendingChange {
  commit(): void;
}

export class NotificationQueue {
  #first: Subscription | undefined;
  #last: Subscription | undefined;
  readonly #label: string;
  #changes: PendingChange[] | undefined;
  #depth = 0;

  constructor(label: string) {
    this.#label = label;
  }

  get batching() {
    return this.#depth !== 0;
  }

  // Each source stages itself once and owns its pending value. Committing can
  // enqueue listeners but must never execute application code.
  stage(change: PendingChange) {
    (this.#changes ??= []).push(change);
  }

  #commit() {
    const changes = this.#changes!;
    this.#changes = undefined;
    for (const change of changes) change.commit();
  }

  subscribers(onEmpty?: () => void) {
    return new Subscribers(this, onEmpty);
  }

  // A subscription belongs to one queue. Its position also tells us whether it
  // already has a turn, and disposal can unlink it without scanning other listeners.
  enqueue(subscription: Subscription) {
    if (subscription.next || this.#last === subscription) return;
    subscription.previous = this.#last;
    if (this.#last) this.#last.next = subscription;
    else this.#first = subscription;
    this.#last = subscription;
  }

  remove(subscription: Subscription) {
    const { previous, next } = subscription;
    if (previous) previous.next = next;
    else if (this.#first === subscription) this.#first = next;
    else return;
    if (next) next.previous = previous;
    else this.#last = previous;
    subscription.previous = undefined;
    subscription.next = undefined;
  }

  flush() {
    if (this.batching || !this.#first) return;
    this.#depth++;
    let errors: unknown[] | undefined;
    try {
      // A commit can enqueue another round. Finish the current snapshot first,
      // even if one of its subscribers failed.
      while (this.#first) {
        const subscription = this.#first;
        this.remove(subscription);
        try {
          subscription.notify();
        } catch (error) {
          (errors ??= []).push(error);
        }
        if (!this.#first && this.#changes) this.#commit();
      }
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
    if (this.batching) return;
    if (this.#changes) this.#commit();
    this.flush();
  }
}
