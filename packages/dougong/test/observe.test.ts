import { setImmediate } from 'node:timers/promises';
import { signal } from '@dougongjs/reactive';
import { expect, it, vi } from 'vitest';
import { definePlugin, install, observe, remove, type ChildLifetime } from 'dougong';
import { extensionPoint } from 'dougong/contracts';
import { change, runningHost, runningPlugin } from '../../../shared/test-support/hosts';

const pause = () => setImmediate();

function recorder() {
  const steps: string[] = [];
  const observer = (value: unknown, lifetime: ChildLifetime) => {
    steps.push(`+${String(value)}`);
    lifetime.defer(async () => {
      await pause();
      steps.push(`-${String(value)}`);
    });
  };
  return { steps, observer };
}

it('gives each value its own Lifetime and skips values that arrive while one ends', async () => {
  const { host, context } = await runningPlugin();
  const [value, setValue] = signal('a');
  const { steps, observer } = recorder();
  observe(context.lifetime, value, observer);
  expect(steps).toEqual(['+a']);

  setValue('b');
  setValue('c');
  await vi.waitFor(() => expect(steps).toEqual(['+a', '-a', '+c']));
  setValue('d');
  setValue('c');
  await pause();
  await pause();
  expect(steps).toEqual(['+a', '-a', '+c']);

  const stopping = host.stop();
  setValue('late');
  await stopping;
  expect(steps).toEqual(['+a', '-a', '+c', '-c']);
});

it('ends through the returned function, even while it replaces a value', async () => {
  const onError = vi.fn<() => void>();
  const { context } = await runningPlugin({ onError });
  const [value, setValue] = signal('a');
  const releasing = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const observer = vi.fn((_: string, lifetime: ChildLifetime) =>
    lifetime.defer(() => {
      releasing.resolve();
      return release.promise;
    }),
  );
  const stop = observe(context.lifetime, value, observer);
  setValue('b');
  await releasing.promise;
  const ended = stop();
  release.resolve();
  await ended;
  setValue('c');
  await pause();
  expect(observer).toHaveBeenCalledOnce();
  expect(onError).not.toHaveBeenCalled();
});

it('follows a value that the observer changes itself', async () => {
  const { context } = await runningPlugin();
  const [value, setValue] = signal(0);
  const { steps, observer } = recorder();
  observe(context.lifetime, value, (current, lifetime) => {
    observer(current, lifetime);
    if (current < 2) setValue(current + 1);
  });
  await vi.waitFor(() => expect(steps).toEqual(['+0', '-0', '+1', '-1', '+2']));
});

it('ends when the source or the observer fails', async () => {
  const onError = vi.fn<() => void>();
  const { host, context } = await runningPlugin({ onError });
  const failure = new Error('observer');
  const [value, setValue] = signal('a');
  const cleanup = vi.fn<() => void>();
  const failing = (current: string, lifetime: ChildLifetime) => {
    lifetime.defer(cleanup);
    if (current === 'b') throw failure;
  };

  setValue('b');
  expect(() => observe(context.lifetime, value, failing)).toThrow(failure);
  await pause();
  expect(cleanup).toHaveBeenCalledTimes(1);
  expect(onError).not.toHaveBeenCalled();

  setValue('a');
  observe(context.lifetime, value, failing);
  setValue('b');
  await vi.waitFor(() =>
    expect(onError).toHaveBeenCalledExactlyOnceWith({ installation: 'subject', error: failure }),
  );
  expect(cleanup).toHaveBeenCalledTimes(3);
  expect(host.inspect()).toMatchObject([{ lifetime: { children: [] } }]);
});

it('does not replace a value whose resources it could not release', async () => {
  const onError = vi.fn<() => void>();
  const { host, context } = await runningPlugin({ onError });
  const failure = new Error('cleanup');
  const [value, setValue] = signal('a');
  const observer = vi.fn((_: string, lifetime: ChildLifetime) =>
    lifetime.defer(() => Promise.reject(failure)),
  );
  observe(context.lifetime, value, observer);
  setValue('b');
  await vi.waitFor(() => expect(onError).toHaveBeenCalledOnce());
  expect(observer).toHaveBeenCalledOnce();
  await expect(host.stop()).rejects.toMatchObject({ code: 'HOST_QUARANTINED', cause: failure });
});

it('follows what other Plugins contribute', async () => {
  const Panels = extensionPoint<string>('observe/panels');
  const steps: string[] = [];
  const shell = definePlugin({
    name: 'shell',
    requires: { panels: Panels },
    setup({ dependencies, lifetime }) {
      observe(lifetime, dependencies.panels, (panels, shown) => {
        const titles = panels.map(({ value }) => value).join();
        steps.push(`+${titles}`);
        shown.defer(() => steps.push(`-${titles}`));
      });
    },
  });
  const panel = (title: string) =>
    definePlugin({
      name: title,
      setup: ({ contributions }) => void contributions.add(Panels, 'panel', title),
    });
  const host = await runningHost([
    install('shell', { plugin: shell }),
    install('notes', { plugin: panel('notes') }),
  ]);
  await vi.waitFor(() => expect(steps.at(-1)).toBe('+notes'));
  await change(host, install('files', { plugin: panel('files') }));
  await vi.waitFor(() => expect(steps.at(-1)).toBe('+notes,files'));
  await change(host, remove('notes'));
  await vi.waitFor(() => expect(steps.at(-1)).toBe('+files'));
  await host.stop();
  expect(steps.at(-1)).toMatch(/^-/);
});
