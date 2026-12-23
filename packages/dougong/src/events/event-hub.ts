import { contractId, type Event } from '../contracts/contracts.js';
import { DougongError } from '../errors/dougong-error.js';
import type { Lifetime, LifetimeContext } from '../lifetime/lifetime.js';
import type { Publications } from '../lifetime/publications.js';

export type EventListener<T> = (payload: T) => unknown;
export type EventArguments<T> = [T] extends [void] ? [payload?: T] : [payload: T];

export interface EventOperations {
  readonly on: <T>(
    token: Event<T>,
    listener: EventListener<T>,
    lifetime?: LifetimeContext,
  ) => Disposable;
  readonly emit: <T>(token: Event<T>, ...payload: EventArguments<T>) => Promise<void>;
}

// Each registration is its own entry, so one function can listen twice.
interface Subscription {
  readonly owner: Lifetime;
  readonly listener: EventListener<never>;
}

export class EventHub {
  readonly #subscriptions = new Map<string, Set<Subscription>>();

  scope(owner: Lifetime, publications: Publications): EventOperations {
    const binding = owner.bind({ hub: this, owner, publications });
    return Object.freeze<EventOperations>({
      on(token, listener, lifetime) {
        if (typeof listener !== 'function')
          throw new TypeError('Event listener must be a function');
        const id = contractId(token, 'event');
        const scope = binding();
        const subscription = { owner: scope.owner.resolveOwner(lifetime), listener };
        return scope.publications.add(
          subscription.owner,
          () => scope.hub.#add(id, subscription),
          () => scope.hub.#delete(id, subscription),
        );
      },
      async emit(token, ...payload) {
        const id = contractId(token, 'event');
        const scope = binding();
        scope.owner.requireActive();
        if (!scope.publications.committed) {
          throw new DougongError(
            'EVENT_BEFORE_COMMIT',
            'Candidate setup cannot emit into the committed event graph',
          );
        }
        await scope.hub.#emit(id, payload[0] as never);
      },
    });
  }

  #add(id: string, subscription: Subscription) {
    const subscriptions = this.#subscriptions.get(id);
    if (subscriptions) subscriptions.add(subscription);
    else this.#subscriptions.set(id, new Set([subscription]));
  }

  #delete(id: string, subscription: Subscription) {
    const subscriptions = this.#subscriptions.get(id);
    subscriptions?.delete(subscription);
    if (!subscriptions?.size) this.#subscriptions.delete(id);
  }

  async #emit(id: string, payload: never): Promise<void> {
    const subscriptions = this.#subscriptions.get(id);
    if (!subscriptions) return;
    const deliveries = [...subscriptions].map((subscription) => {
      const { owner, listener } = subscription;
      // An earlier listener can withdraw this one or close its owner.
      if (!subscriptions.has(subscription) || !owner.acceptsWork) return undefined;
      return owner.borrow(() => listener(payload));
    });
    const results = await Promise.allSettled(deliveries);
    const errors = results.flatMap((result) =>
      result.status === 'rejected' ? [result.reason] : [],
    );
    if (errors.length) throw new AggregateError(errors, `Event '${id}' listeners failed`);
  }
}
