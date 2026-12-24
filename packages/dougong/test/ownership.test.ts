import { setImmediate } from 'node:timers/promises';
import { describe, expect, it, vi } from 'vitest';
import type { Host, LifetimeContext, PluginContext } from 'dougong';
import { event, extensionPoint } from 'dougong/contracts';
import { runningPlugin } from '../../../shared/test-support/hosts';

const Save = event<void>('ownership/save');
const Commands = extensionPoint<() => unknown>('ownership/commands');

interface Subject {
  readonly host: Host;
  readonly context: PluginContext;
}

function listen({ context }: Subject, save: () => unknown, owner: LifetimeContext) {
  context.events.on(Save, save, owner);
  return () => context.events.emit(Save);
}

function contribute({ host, context }: Subject, save: () => unknown, owner: LifetimeContext) {
  context.contributions.add(Commands, 'save', save, owner);
  const entry = { installation: 'subject', key: 'save' };
  return async () => host.contributions(Commands).use(entry, (run) => run());
}

const refused = { status: 'rejected', reason: { code: 'CONTRIBUTION_UNAVAILABLE' } };

describe.each([
  ['a listener', listen, { status: 'fulfilled' }],
  ['a contribution', contribute, refused],
])('the Lifetime that %s was given', (_, register, outcomeOfALateCall) => {
  it.each(['the call itself', 'somebody else'])(
    'waits for a call that is running when it is closed by %s',
    async (closer) => {
      const subject = await runningPlugin();
      const { host, context } = subject;
      const file = context.lifetime.child('file');
      const steps: string[] = [];
      file.defer(() => steps.push('close'));
      const finish = Promise.withResolvers<void>();
      let closing: Promise<void> | undefined;
      const save = vi.fn(async () => {
        if (closer === 'the call itself') closing = file.dispose();
        await finish.promise;
        steps.push('write');
      });
      const call = register(subject, save, file);
      const running = call();
      closing ??= file.dispose();
      await setImmediate();
      expect(steps).toEqual([]);
      expect(host.inspect()).toMatchObject([
        { lifetime: { work: 1, children: [{ phase: 'disposing', work: 1, cleanups: 1 }] } },
      ]);
      await expect(host.stop()).rejects.toMatchObject({ code: 'HOST_BUSY' });
      await expect(Promise.allSettled([call()])).resolves.toMatchObject([outcomeOfALateCall]);
      expect(save).toHaveBeenCalledOnce();

      finish.resolve();
      await closing;
      expect(steps).toEqual(['write', 'close']);
      await host.stop();
      await running;
    },
  );

  it('has not closed before a call has ended for the Host as well', async () => {
    const subject = await runningPlugin();
    const file = subject.context.lifetime.child('file');
    const finish = Promise.withResolvers<void>();
    const running = register(subject, () => finish.promise, file)();
    const closing = file.dispose();
    finish.resolve();
    await closing;
    expect(subject.host.inspect()).toMatchObject([{ lifetime: { work: 0, children: [] } }]);
    await subject.host.stop();
    await running;
  });

  it('lets nobody in from the moment it begins to close', async () => {
    const subject = await runningPlugin();
    const file = subject.context.lifetime.child('file');
    const save = vi.fn<() => void>();
    let lateCall: Promise<unknown> | undefined;
    file.signal.addEventListener('abort', () => {
      lateCall = call();
    });
    const call = register(subject, save, file);
    await file.dispose();
    await expect(Promise.allSettled([lateCall])).resolves.toMatchObject([outcomeOfALateCall]);
    expect(save).not.toHaveBeenCalled();
  });

  it('is done with a call however that ends', async () => {
    const subject = await runningPlugin();
    const { host, context } = subject;
    const file = context.lifetime.child('file');
    let save: () => unknown = () => {};
    const call = register(subject, () => save(), file);
    const failure = new Error('disk full');
    const fail = () => {
      throw failure;
    };
    for (save of [fail, () => 'saved', () => Promise.resolve(), () => Promise.reject(failure)]) {
      await Promise.allSettled([call()]);
      expect(host.inspect()).toMatchObject([{ lifetime: { work: 0, children: [{ work: 0 }] } }]);
    }
    await file.dispose();
    await host.stop();
  });
});
