import { expect, it, vi } from 'vitest';
import { installPlugin, stagePlugin } from '../../../shared/test-support/plugins';
import type { Event } from '../src/contracts/contracts';
import { EventHub } from '../src/events/event-hub';
import { type ChildLifetime, createHost, definePlugin, type PluginContext } from '../src/index';
import { event, extensionPoint, service } from 'dougong/contracts';
import { Lifetime } from '../src/lifetime/lifetime';
import { Publications } from '../src/lifetime/publications';

function scope(hub = new EventHub(), report: (error: unknown) => void = () => undefined) {
  const owner = new Lifetime({ label: 'test', report });
  const publications = new Publications();
  return { owner, publications, events: hub.scope(owner, publications) };
}

it('closes all descendant event entrances before cancellation and while tasks settle', async () => {
  const ping = event<void>('boundary.ping');
  const items = extensionPoint<number>('boundary.items');
  const blocked = Promise.withResolvers<void>();
  const aborted = Promise.withResolvers<void>();
  let parent!: ChildLifetime;
  let child!: ChildLifetime;
  let emit!: () => Promise<void>;
  const heard = vi.fn<() => void>();
  const host = createHost();
  const initial = host.change();
  stagePlugin(
    initial,
    {
      name: 'boundary.owner',
      setup(context) {
        parent = context.lifetime.child('parent');
        child = parent.child('child').child('grandchild');
        context.events.on(ping, heard, child);
        context.contributions.add(items, 'item', 1, child);
        parent.spawn((signal) => {
          signal.onAbort(() => {
            void emit();
            aborted.resolve();
          });
          return blocked.promise;
        });
      },
    },
    'owner',
  );
  stagePlugin(
    initial,
    {
      name: 'boundary.emitter',
      setup(context) {
        emit = () => context.events.emit(ping);
      },
    },
    'emitter',
  );
  await host.apply(await host.plan(initial));
  await host.start();
  const stopping = parent[Symbol.asyncDispose]();
  try {
    await emit();
    await aborted.promise;
    await emit();
    expect(heard).not.toHaveBeenCalled();
    expect(host.contributions(items).get().length).toBe(0);
    expect(() => child.defer(() => undefined)).toThrow('closed');
  } finally {
    blocked.resolve();
    await stopping;
    await host.stop();
  }
});

it('does not grant Event listeners the hub, root Lifetime, or detach authority as their receiver', async () => {
  const notice = event<void>('authority/notice');
  let retainedContext!: PluginContext<{}>;
  let receiver: unknown = null;
  await using host = createHost();
  await installPlugin(host, {
    name: 'owner',
    setup(context) {
      retainedContext = context;
      context.events.on(notice, function (this: unknown) {
        receiver = this;
      });
    },
  });
  await host.start();
  await retainedContext.events.emit(notice);
  expect(receiver).toBeUndefined();
});

it('broadcasts to available owners while a sealed listener waits for its dependent to stop', async () => {
  const notice = event<void>('notice');
  const value = service<number>('value');
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const sealed = vi.fn<() => void>();
  const available = vi.fn<() => void>();
  let emit!: () => Promise<void>;
  const host = createHost();
  const initial = host.change();
  stagePlugin(initial, {
    name: 'listener',
    provides: { value },
    setup({ events }) {
      events.on(notice, sealed);
      return { value: 1 };
    },
  });
  stagePlugin(initial, {
    name: 'dependent',
    requires: { value },
    setup({ lifetime }) {
      lifetime.defer(() => {
        entered.resolve();
        return resume.promise;
      });
    },
  });
  stagePlugin(initial, {
    name: 'unrelated',
    setup({ events }) {
      events.on(notice, available);
      emit = () => events.emit(notice);
    },
  });
  await host.apply(await host.plan(initial));
  await host.start();
  const change = host.change();
  change.remove(host.installation('listener')!);
  change.remove(host.installation('dependent')!);
  const removing = host.apply(await host.plan(change));
  try {
    await entered.promise;
    await emit();
    expect(sealed).not.toHaveBeenCalled();
    expect(available).toHaveBeenCalledOnce();
  } finally {
    resume.resolve();
    await removing;
    await host.stop();
  }
});

it('rejects unissued owners before either publication can escape to the root', async () => {
  const notice = event<void>('notice');
  const point = extensionPoint<number>('items');
  await using host = createHost();
  const initial = host.change();
  initial.install('owner', {
    plugin: definePlugin({
      name: 'owner',
      setup({ lifetime, events, contributions }) {
        const child = lifetime.child('session');
        for (const owner of [{ lifetime: child }, { ...child }, null]) {
          expect(() => events.on(notice, () => undefined, owner as never)).toThrow(TypeError);
          expect(() => contributions.add(point, 'item', 1, owner as never)).toThrow(TypeError);
        }
      },
    }),
  });
  await host.apply(await host.plan(initial));
  await host.start();
  expect(host.instances.get()[0]!.lifetime.publications).toBe(0);
});

it('keeps an event receiver alive until its handler finishes', async () => {
  const { owner, publications, events } = scope();
  const work = event<void>('work');
  const pending = Promise.withResolvers<void>();
  let released = false;
  owner.defer(() => {
    released = true;
  });
  events.on(work, async () => {
    await pending.promise;
    expect(released).toBe(false);
  });
  publications.commit();
  const delivery = events.emit(work);
  expect(owner.busy).toBe(true);
  pending.resolve();
  await delivery;
  await owner.stop();
  expect(released).toBe(true);
});

it('does not publish candidate listeners and rejects candidate emission', async () => {
  const hub = new EventHub();
  const committed = scope(hub);
  committed.publications.commit();
  const { owner, publications, events } = scope(hub);
  const notice = event<void>('candidate');
  const listener = vi.fn<() => void>();
  events.on(notice, listener);
  await committed.events.emit(notice);
  expect(listener).not.toHaveBeenCalled();
  await expect(events.emit(notice)).rejects.toMatchObject({ code: 'EVENT_BEFORE_COMMIT' });
  publications.commit();
  await events.emit(notice);
  expect(listener).toHaveBeenCalledOnce();
  await owner.stop();
  await expect(events.emit(notice)).rejects.toMatchObject({ code: 'LIFETIME_DISPOSED' });
  await committed.owner.stop();
});

it('validates the emitted token before rejecting candidate emission', async () => {
  const { owner, events } = scope();
  const mistaken = service<void>('mistaken-event') as unknown as Event<void>;
  await expect(events.emit(mistaken)).rejects.toThrow(TypeError);
  await owner.stop();
});

it('attributes explicit child event ownership to the child borrow', async () => {
  const { owner, publications, events } = scope();
  const child = owner.createContext().child('session');
  const notice = event<void>('child-work');
  const pending = Promise.withResolvers<void>();
  let released = false;
  child.defer(() => {
    released = true;
  });
  events.on(notice, () => pending.promise, child);
  publications.commit();
  const delivery = events.emit(notice);
  const closed = child[Symbol.asyncDispose]();
  expect(owner.busy).toBe(true);
  expect(released).toBe(false);
  pending.resolve();
  await delivery;
  await closed;
  expect(released).toBe(true);
  await owner.stop();
});

it('delivers an event only to listeners registered when it was emitted and still registered', async () => {
  const { owner, publications, events } = scope();
  const notice = event<void>('reentrant');
  const trace: string[] = [];
  let withdrawn!: Disposable;
  events.on(notice, () => {
    trace.push('first');
    withdrawn[Symbol.dispose]();
    events.on(notice, () => trace.push('late'));
  });
  withdrawn = events.on(notice, () => trace.push('withdrawn'));
  publications.commit();
  await events.emit(notice);
  expect(trace).toEqual(['first']);
  await owner.stop();
});

it('rejects an event emitted by a cleanup, even when other owners listen', async () => {
  const hub = new EventHub();
  const listening = scope(hub);
  const closing = scope(hub);
  const notice = event<void>('closing');
  const heard = vi.fn<() => void>();
  listening.events.on(notice, heard);
  closing.owner.defer(() => closing.events.emit(notice));
  for (const { publications } of [listening, closing]) publications.commit();
  await expect(closing.owner.stop()).rejects.toMatchObject({
    errors: [{ code: 'LIFETIME_DISPOSED' }],
  });
  expect(heard).not.toHaveBeenCalled();
  await listening.owner.stop();
});

it('does not report foreground event failures a second time', async () => {
  const report = vi.fn<(error: unknown) => void>();
  const { owner, publications, events } = scope(new EventHub(), report);
  const notice = event<void>('failure');
  const failure = new Error('listener failed');
  events.on(notice, () => {
    throw failure;
  });
  publications.commit();
  await expect(events.emit(notice)).rejects.toMatchObject({ errors: [failure] });
  expect(report).not.toHaveBeenCalled();
  expect(owner.busy).toBe(false);
  await owner.stop();
});

it('owns child event listeners independently of the parent', async () => {
  const { owner, publications, events } = scope();
  const child = owner.child('child');
  const notice = event<string>('child-notice');
  const rootListener = vi.fn<() => void>();
  const childListener = vi.fn<() => void>();
  events.on(notice, rootListener);
  events.on(notice, childListener, child);
  publications.commit();
  await events.emit(notice, 'before');
  await child[Symbol.asyncDispose]();
  await events.emit(notice, 'after');
  expect(rootListener.mock.calls).toEqual([['before'], ['after']]);
  expect(childListener.mock.calls).toEqual([['before']]);
  await owner.stop();
});
