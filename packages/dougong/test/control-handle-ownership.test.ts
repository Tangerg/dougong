import type { CancellationSignal } from '../src/index';
import { expect, it, vi } from 'vitest';
import type { Resource } from '../src/lifetime/resource';
import { ContributionRegistry } from '../src/contributions/contribution-registry';
import { EventHub } from '../src/events/event-hub';
import { Lifetime } from '../src/lifetime/lifetime';
import { observe } from '../src/lifetime/observe';
import { Publications } from '../src/lifetime/publications';
import { event, extensionPoint } from '../src/contracts/contracts';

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
    const publications = new Publications();
    const notice = event<void>('owned/notice');
    const events = new EventHub().scope(owner, publications);
    const subscription = events.on(notice, listener);
    const items = extensionPoint<number>('owned/items');
    const registry = new ContributionRegistry(() => undefined);
    const contribution = registry.scope(owner, publications, 'owner').add(items, 'item', 1);
    const readable = { get: () => 1, subscribe: () => ({ [Symbol.dispose]() {} }) };
    const observation = observe(owner.createContext(), readable, () => {});
    const handles = [task, deferred, interruption, subscription, contribution, observation];
    publications.commit();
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
      await events.emit(notice);
      expect(listener).toHaveBeenCalledOnce();
      contribution.update(2);
      expect(
        await registry
          .view<number>(items.id)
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
      await observation[Symbol.asyncDispose]();

      expect(cleanup).toHaveBeenCalledOnce();
      expect(interrupt).not.toHaveBeenCalled();
      await events.emit(notice);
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
