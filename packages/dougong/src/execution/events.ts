import type { LifetimeContext } from '../lifetime/lifetime.js';
import type { Instance, Roster } from './instance.js';

interface Listener {
  readonly instance: Instance;
  readonly owner: LifetimeContext;
  readonly receive: (payload: never) => unknown;
}

export class Events {
  readonly #roster: Roster;
  readonly #listeners = new Map<string, Set<Listener>>();

  constructor(roster: Roster) {
    this.#roster = roster;
  }

  listen(event: string, listener: Listener): () => void {
    const listeners = this.#listeners.get(event) ?? new Set();
    this.#listeners.set(event, listeners);
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  // Calls the listeners in declaration order without waiting for one before the next.
  async emit(event: string, payload: unknown): Promise<void> {
    const listeners = this.#listeners.get(event);
    if (!listeners) return;
    const results = await Promise.allSettled(
      this.#roster.arrange(listeners).map(async (listener) => {
        const { instance, owner, receive } = listener;
        // An earlier listener can remove this one or begin a command that stops its Instance.
        if (listeners.has(listener) && this.#roster.isAvailable(instance))
          await instance.borrow(owner, () => receive(payload as never));
      }),
    );
    const errors = results.flatMap((result) =>
      result.status === 'rejected' ? [result.reason] : [],
    );
    if (errors.length) throw new AggregateError(errors, `Listeners of '${event}' failed`);
  }
}
