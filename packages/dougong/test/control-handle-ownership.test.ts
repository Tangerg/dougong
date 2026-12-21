import type { CancellationSignal } from '../src/index';
import { expect, it, vi } from 'vitest';
import type { Resource } from '../src/lifetime/resource';
import { ContributionRegistry } from '../src/contributions/contribution-registry';
import { EventHub } from '../src/events/event-hub';
import { Lifetime } from '../src/lifetime/lifetime';

const adoptionMethods = ['use', 'acquire'] as const;

async function rejectAdoption(
  owner: Lifetime,
  method: (typeof adoptionMethods)[number],
  handle: Resource,
) {
  await expect(async () => {
    if (method === 'acquire') await owner.acquire(() => handle);
    else owner[method](handle);
  }).rejects.toThrow(TypeError);
}

it.each(adoptionMethods)(
  'rejects active and terminal control handles through %s without advancing their owners',
  async (method) => {
    const owner = new Lifetime({ label: 'owner', report() {} });
    const other = new Lifetime({ label: 'other', report() {} });
    const entered = Promise.withResolvers<CancellationSignal>();
    const finish = Promise.withResolvers<void>();
    const cleanup = vi.fn<() => void>();
    const interrupt = vi.fn<() => void>();
    const listener = vi.fn<() => void>();
    const task = owner.spawn(async (signal) => {
      entered.resolve(signal);
      await finish.promise;
    });
    const deferred = owner.defer(cleanup);
    const interruption = owner.interrupt(interrupt);
    const hub = new EventHub();
    const subscription = hub.stage('owned/notice', listener, owner);
    const registry = new ContributionRegistry(() => undefined);
    const store = registry.store<number>('owned/items');
    const contribution = store.stage('owner', 'item', 1, owner);
    const handles = [task, deferred, interruption, subscription, contribution];
    owner.publish();
    const signal = await entered.promise;
    const before = owner.snapshot();

    try {
      for (const target of [owner, other])
        for (const handle of handles) await rejectAdoption(target, method, handle);

      expect(owner.snapshot()).toEqual(before);
      expect(other.snapshot()).toMatchObject({ cleanups: 0, acquisitions: 0 });
      expect(signal.aborted).toBe(false);
      expect(cleanup).not.toHaveBeenCalled();
      expect(interrupt).not.toHaveBeenCalled();
      await hub.emit('owned/notice', undefined);
      expect(listener).toHaveBeenCalledOnce();
      contribution.update(2);
      expect(
        await registry
          .view<number>('owned/items')
          .use({ installation: 'owner', key: 'item' }, (value) => value),
      ).toBe(2);

      const taskCompletion = task[Symbol.asyncDispose]();
      expect(task[Symbol.asyncDispose]()).toBe(taskCompletion);
      expect(signal.aborted).toBe(true);
      finish.resolve();
      await taskCompletion;
      const cleanupCompletion = deferred[Symbol.asyncDispose]();
      expect(deferred[Symbol.asyncDispose]()).toBe(cleanupCompletion);
      await cleanupCompletion;
      interruption[Symbol.dispose]();
      subscription[Symbol.dispose]();
      contribution[Symbol.dispose]();

      expect(cleanup).toHaveBeenCalledOnce();
      expect(interrupt).not.toHaveBeenCalled();
      await hub.emit('owned/notice', undefined);
      expect(listener).toHaveBeenCalledOnce();
      expect(owner.snapshot()).toMatchObject({
        cleanups: 0,
        interrupts: 0,
        tasks: 0,
        acquisitions: 0,
        publications: 0,
      });
      for (const target of [owner, other])
        for (const handle of handles) await rejectAdoption(target, method, handle);
      expect(other.snapshot()).toMatchObject({ cleanups: 0, acquisitions: 0 });
    } finally {
      finish.resolve();
      await Promise.all([owner.stop(), other.stop()]);
    }
  },
);
