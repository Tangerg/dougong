import type { LifetimeContext } from '../lifetime/lifetime.js';
import type { Instance, Instances } from './instance.js';

export interface Listener {
  readonly owner: LifetimeContext;
  readonly receive: (payload: never) => unknown;
}

export async function emit(
  available: () => Instances,
  event: string,
  payload: unknown,
): Promise<void> {
  const calls: Array<{ readonly instance: Instance; readonly listener: Listener }> = [];
  for (const instance of available().values())
    for (const listener of instance.listeners.get(event) ?? []) calls.push({ instance, listener });
  const results = await Promise.allSettled(
    calls.map(async ({ instance, listener }) => {
      const { owner, receive } = listener;
      const stillAvailable = available().get(instance.id) === instance;
      const stillListening = instance.listeners.get(event)?.has(listener) && !owner.signal.aborted;
      if (stillAvailable && stillListening)
        await instance.borrow(owner, () => receive(payload as never));
    }),
  );
  const errors = results.flatMap((result) => (result.status === 'rejected' ? [result.reason] : []));
  if (errors.length) throw new AggregateError(errors, `Listeners of '${event}' failed`);
}
