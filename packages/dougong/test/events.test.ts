import { expect, it, vi } from 'vitest';
import {
  definePlugin,
  install,
  remove,
  type AnyPlugin,
  type EventOperations,
  type LifetimeContext,
} from 'dougong';
import { event, service } from 'dougong/contracts';
import { change, runningHost, runningPlugin } from '../../../shared/test-support/hosts';

const Opened = event<string>('events/opened');

function listening(name: string, listener: (payload: string) => unknown) {
  return definePlugin({ name, setup: ({ events }) => void events.on(Opened, listener) });
}

async function runningEmitter(listeners: readonly AnyPlugin[]) {
  let context!: { readonly events: EventOperations; readonly lifetime: LifetimeContext };
  const emitter = definePlugin({
    name: 'emitter',
    setup(value) {
      context = value;
    },
  });
  const host = await runningHost(
    [...listeners, emitter].map((plugin) => install(plugin.name, { plugin })),
  );
  return { host, ...context };
}

it('calls the listeners in declaration order and waits for all of them', async () => {
  const steps: string[] = [];
  const finish = Promise.withResolvers<void>();
  const { events } = await runningEmitter([
    listening('first', async (payload) => {
      steps.push(`first ${payload}`);
      await finish.promise;
      steps.push('finished');
    }),
    listening('second', (payload) => steps.push(`second ${payload}`)),
  ]);
  const emission = events.emit(Opened, 'file');
  expect(steps).toEqual(['first file', 'second file']);
  finish.resolve();
  await emission;
  expect(steps.at(-1)).toBe('finished');
});

it('tells the emitter about every failure', async () => {
  const errors = [new Error('first'), new Error('second')];
  const last = vi.fn<() => void>();
  const { events } = await runningEmitter([
    listening('first', () => {
      throw errors[0];
    }),
    listening('second', () => Promise.reject(errors[1])),
    listening('last', last),
  ]);
  await expect(events.emit(Opened, 'file')).rejects.toMatchObject({ errors });
  expect(last).toHaveBeenCalledOnce();
});

it('reaches and accepts nobody who is not running', async () => {
  const received: string[] = [];
  const { host, events } = await runningEmitter([
    listening('listener', (payload) => received.push(payload)),
  ]);
  const starting = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const newcomer = definePlugin({
    name: 'newcomer',
    async setup(context) {
      context.events.on(Opened, (payload) => received.push(`newcomer ${payload}`));
      await expect(context.events.emit(Opened, 'early')).rejects.toMatchObject({
        code: 'INSTANCE_NOT_RUNNING',
        details: { contract: 'events/opened', installations: ['newcomer'] },
      });
      starting.resolve();
      await finish.promise;
    },
  });
  const changing = change(host, install('newcomer', { plugin: newcomer }), remove('listener'));
  await starting.promise;
  await events.emit(Opened, 'during');
  finish.resolve();
  await changing;
  await events.emit(Opened, 'after');
  expect(received).toEqual(['newcomer after']);

  await host.stop();
  await expect(events.emit(Opened, 'late')).rejects.toMatchObject({ code: 'INSTANCE_NOT_RUNNING' });
  const { context: other } = await runningPlugin();
  expect(() => events.on(Opened, () => {}, other.lifetime)).toThrow(
    expect.objectContaining({ code: 'LIFETIME_DISPOSED' }),
  );
});

it('skips a listener that an earlier one removed', async () => {
  const { events, lifetime } = await runningEmitter([]);
  const owned = vi.fn<() => void>();
  const removed = vi.fn<() => void>();
  const child = lifetime.child('window');
  const removeItself = events.on(Opened, () => {
    void child.dispose();
    remove();
    removeItself();
  });
  events.on(Opened, owned, child);
  const remove = events.on(Opened, removed);
  await events.emit(Opened, 'file');
  expect(owned).not.toHaveBeenCalled();
  expect(removed).not.toHaveBeenCalled();
  expect(() => events.on(Opened, owned, child)).toThrow(
    expect.objectContaining({ code: 'LIFETIME_DISPOSED' }),
  );
});

it('reaches a listener even if an earlier one is removed twice', async () => {
  const { events } = await runningEmitter([]);
  const remove = events.on(Opened, () => {});
  remove();
  const listener = vi.fn<(file: string) => void>();
  events.on(Opened, listener);
  remove();
  await events.emit(Opened, 'file');
  expect(listener).toHaveBeenCalledExactlyOnceWith('file');
});

it('skips a listener whose Plugin an earlier one is stopping', async () => {
  const Files = service<string>('events/files');
  const skipped = vi.fn<() => void>();
  const provider = definePlugin({
    name: 'provider',
    provides: { files: Files },
    setup({ events }) {
      events.on(Opened, skipped);
      return { files: 'files' };
    },
  });
  const consumer = definePlugin({
    name: 'consumer',
    requires: { files: Files },
    setup: ({ events }) => void events.on(Opened, skipped),
  });
  let begin!: () => void;
  const { host, events } = await runningEmitter([
    listening('first', () => begin()),
    provider,
    consumer,
  ]);
  const plan = await host.plan([remove('provider'), remove('consumer')]);
  let removal: Promise<void> | undefined;
  begin = () => (removal = host.apply(plan));
  await events.emit(Opened, 'file');
  await removal;
  expect(skipped).not.toHaveBeenCalled();
});

it('lets a listener close the Lifetime it belongs to', async () => {
  const { events, lifetime } = await runningEmitter([]);
  const steps: string[] = [];
  const child = lifetime.child('window');
  child.defer(() => steps.push('closed'));
  const close = async () => {
    await child.dispose();
    steps.push('listener');
  };
  events.on(Opened, close, child);
  await events.emit(Opened, 'file');
  expect(steps).toEqual(['closed', 'listener']);
});

it('holds the Instance of a listener until it has finished', async () => {
  const finish = Promise.withResolvers<void>();
  const { host, events } = await runningEmitter([listening('listener', () => finish.promise)]);
  const emission = events.emit(Opened, 'file');
  expect(host.inspect()).toMatchObject([{ lifetime: { work: 1 } }, { lifetime: { work: 0 } }]);
  await expect(change(host, remove('listener'))).rejects.toMatchObject({
    code: 'HOST_BUSY',
    details: { installations: ['listener'] },
  });
  await change(host, install('other', { plugin: listening('other', () => {}) }));
  finish.resolve();
  await emission;
  await change(host, remove('listener'));
});

it('has nothing to wait for when nobody listens', async () => {
  const { events } = await runningEmitter([]);
  await expect(events.emit(event<string>('events/ignored'), 'file')).resolves.toBeUndefined();
});

it('reaches others from a cleanup, but no longer the Plugin that is stopping', async () => {
  const Closed = event<void>('events/closed');
  const received: string[] = [];
  const plugin = (name: string) =>
    definePlugin({
      name,
      setup({ events, lifetime }) {
        events.on(Closed, () => received.push(name));
        lifetime.defer(() => events.emit(Closed));
      },
    });
  const host = await runningHost([
    install('leaving', { plugin: plugin('leaving') }),
    install('staying', { plugin: plugin('staying') }),
  ]);
  await change(host, remove('leaving'));
  expect(received).toEqual(['staying']);
});
