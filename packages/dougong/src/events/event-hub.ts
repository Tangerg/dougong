import { captureContract, type Event } from "../contracts/contracts.js";
import { DougongError } from "../errors/dougong-error.js";
import type { Lifetime, LifetimeContext } from "../lifetime/lifetime.js";
import { disposeSymbol, type Publication } from "../lifetime/resource.js";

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

interface ListenerBinding<T> {
  readonly hub: EventHub;
  readonly listener: EventListener<T>;
  readonly owner: Lifetime;
}

class ListenerRegistration<T> implements Publication {
  readonly #eventId: string;
  #binding: ListenerBinding<T> | undefined;
  readonly handle: Disposable;

  constructor(
    hub: EventHub,
    eventId: string,
    listener: EventListener<T>,
    owner: Lifetime,
    withdraw: () => void,
  ) {
    this.#eventId = eventId;
    this.#binding = { hub, listener, owner };
    this.handle = Object.freeze({ [disposeSymbol]: withdraw });
  }

  publish() {
    const binding = this.#binding;
    if (!binding) return;
    binding.hub.add(this.#eventId, this);
  }

  invoke(payload: T): Promise<unknown> {
    const binding = this.#binding;
    if (!binding?.owner.acceptsWork) return Promise.resolve();
    const { owner, listener } = binding;
    return owner.borrow(() => listener(payload));
  }

  [disposeSymbol]() {
    const binding = this.#binding;
    if (!binding) return;
    this.#binding = undefined;
    binding.hub.delete(this.#eventId, this);
  }
}

export class EventHub {
  readonly #listeners = new Map<string, Set<ListenerRegistration<unknown>>>();

  scope(owner: Lifetime): EventOperations {
    const binding = owner.bind({ owner, hub: this });
    return Object.freeze<EventOperations>({
      on(token, listener, lifetime) {
        if (typeof listener !== "function")
          throw new TypeError("Event listener must be a function");
        const { id } = captureContract(token, "event");
        const scope = binding();
        return scope.hub.stage(id, listener, scope.owner.resolveOwner(lifetime));
      },
      async emit(token, ...payload) {
        const { id } = captureContract(token, "event");
        const scope = binding();
        if (!scope.owner.resolveOwner().published) {
          throw new DougongError(
            "EVENT_BEFORE_COMMIT",
            "Candidate setup cannot emit into the committed event graph",
          );
        }
        await scope.hub.emit(id, payload[0]);
      },
    });
  }

  stage<T>(eventId: string, listener: EventListener<T>, owner: Lifetime): Disposable {
    return owner.stage(
      (withdraw) => new ListenerRegistration(this, eventId, listener, owner, withdraw),
    );
  }

  add<T>(eventId: string, registration: ListenerRegistration<T>) {
    const listeners = this.#listeners.get(eventId) ?? new Set();
    listeners.add(registration as ListenerRegistration<unknown>);
    this.#listeners.set(eventId, listeners);
  }

  delete<T>(eventId: string, registration: ListenerRegistration<T>) {
    const listeners = this.#listeners.get(eventId);
    if (!listeners) return;
    listeners.delete(registration as ListenerRegistration<unknown>);
    if (!listeners.size) this.#listeners.delete(eventId);
  }

  async emit<T>(eventId: string, payload: T): Promise<void> {
    const listeners = [...(this.#listeners.get(eventId) ?? [])];
    const results = await Promise.allSettled(listeners.map((listener) => listener.invoke(payload)));
    const errors = results.flatMap((result) =>
      result.status === "rejected" ? [result.reason] : [],
    );
    if (errors.length) throw new AggregateError(errors, `Event '${eventId}' listeners failed`);
  }
}
