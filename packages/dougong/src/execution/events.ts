import type { Readable } from '@dougongjs/reactive';
import type { LifetimeContext } from '../lifetime/lifetime.js';
import type { Instance, Instances } from './instance.js';

export interface Listener {
  readonly owner: LifetimeContext;
  readonly receive: (payload: never) => unknown;
}

// Calls the listeners in declaration order without waiting for one before the next.
export async function emit(
  available: Readable<Instances>,
  event: string,
  payload: unknown,
): Promise<void> {
  const calls: Array<{ readonly instance: Instance; readonly listener: Listener }> = [];
  for (const instance of available.get().values())
    for (const listener of instance.listeners.get(event) ?? []) calls.push({ instance, listener });
  const results = await Promise.allSettled(
    calls.map(async ({ instance, listener }) => {
      // An earlier listener can remove this one or begin a command that stops its Instance.
      const listening = instance.listeners.get(event)!.has(listener);
      if (listening && available.get().get(instance.id) === instance)
        await instance.borrow(listener.owner, () => listener.receive(payload as never));
    }),
  );
  const errors = results.flatMap((result) => (result.status === 'rejected' ? [result.reason] : []));
  if (errors.length) throw new AggregateError(errors, `Listeners of '${event}' failed`);
}
