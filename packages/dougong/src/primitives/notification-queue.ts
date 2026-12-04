// Generated from shared/runtime-primitives/notification-queue.ts.
import { assertSynchronous, type SynchronousResult } from "./async-result.js";
import { disposeSymbol } from "./disposal-runtime.js";
import { combineFailures } from "./failures.js";

interface SubscriptionBinding {
  readonly members: Set<NotificationSubscription>;
  readonly pending: Set<NotificationSubscription>;
  readonly listener: () => void;
  readonly onEmpty: (() => void) | undefined;
}

export class NotificationSubscription {
  #binding: SubscriptionBinding | undefined;

  constructor(binding: SubscriptionBinding) {
    this.#binding = binding;
  }

  enqueue() {
    this.#binding!.pending.add(this);
  }

  notify() {
    const { listener } = this.#binding!;
    listener();
  }

  close() {
    const binding = this.#binding;
    if (!binding) return;
    this.#binding = undefined;
    binding.members.delete(this);
    binding.pending.delete(this);
    if (!binding.members.size) binding.onEmpty?.();
  }
}

export class NotificationQueue {
  readonly #pending = new Set<NotificationSubscription>();
  readonly #label: string;
  #depth = 0;

  constructor(label: string) {
    this.#label = label;
  }

  subscribe(
    members: Set<NotificationSubscription>,
    listener: () => void,
    onEmpty?: () => void,
  ): Disposable {
    const subscription = new NotificationSubscription({
      members,
      pending: this.#pending,
      listener,
      onEmpty,
    });
    members.add(subscription);
    return Object.freeze({ [disposeSymbol]: () => subscription.close() });
  }

  // A nested flush leaves delivery to the outer drain. Dependents can advance once it completes.
  flush(): boolean {
    if (this.#depth) return false;
    if (!this.#pending.size) return true;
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
    return true;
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
