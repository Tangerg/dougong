import { setImmediate } from 'node:timers/promises';
import {
  createHost,
  definePlugin,
  install,
  remove,
  type AnyPlugin,
  type Plan,
  type PluginContext,
} from 'dougong';
import { optional, service } from 'dougong/contracts';
import { describe, expect, it, vi } from 'vitest';
import { allowPermissions, importPlugin } from '@dougongjs/platform';
import { expectCollected } from '../../../shared/test-support/garbage';
import { change, runningHost } from '../../../shared/test-support/hosts';
import { build, idle, installedModules, runningPlatform } from './fixtures';

describe('loading', () => {
  it('authorizes an Artifact before its module runs', async () => {
    const steps: string[] = [];
    const { platform } = await runningPlatform({
      authorize: async ({ manifest }) => {
        await setImmediate();
        steps.push(`authorize ${manifest.permissions.join()}`);
      },
      load: (reference) => {
        steps.push(`load ${reference}`);
        return idle(reference);
      },
    });
    platform.select(build('markdown', '1', { permissions: ['files:read'] }));
    await platform.deliver({ event: 'startup' });
    expect(steps).toEqual(['authorize files:read', 'load markdown@1']);
  });

  it('grants only the permissions that the application allows', async () => {
    const load = vi.fn(idle);
    const authorize = allowPermissions('files:read');
    const { host, platform } = await runningPlatform({ load, authorize });
    platform.select(
      build('markdown', '1', { permissions: ['files:read'] }),
      build('sync', '1', { permissions: ['files:read', 'network', 'clipboard'] }),
    );
    await platform.deliver({ install: ['markdown'] });
    await expect(platform.deliver({ install: ['sync'] })).rejects.toMatchObject({
      code: 'ARTIFACT_UNAVAILABLE',
      cause: { code: 'PERMISSION_DENIED', message: expect.stringContaining(': network, clip') },
    });
    expect(load.mock.calls).toEqual([['markdown@1']]);
    expect(installedModules(host)).toEqual(['markdown@1']);
  });

  it('grants no permission unless the application says so', async () => {
    const { platform } = await runningPlatform();
    platform.select(build('markdown', '1', { permissions: ['files:read'] }));
    await expect(platform.deliver({ event: 'startup' })).rejects.toMatchObject({
      code: 'ARTIFACT_UNAVAILABLE',
      cause: { code: 'PERMISSION_DENIED' },
    });
  });

  it('names every Artifact that failed and tries them again the next time', async () => {
    const offline = new Error('offline');
    const modules: Record<string, unknown> = { 'broken@1': { default: 'nothing' } };
    const load = vi.fn((reference: string) => {
      if (reference === 'remote@1' && load.mock.calls.length <= 3) throw offline;
      return reference in modules ? modules[reference] : idle(reference);
    });
    const { host, platform } = await runningPlatform({ load });
    platform.select(build('remote'), build('broken'), build('theme'));
    const error = await platform.deliver({ event: 'startup' }).catch((reason) => reason);
    expect(error).toMatchObject({
      code: 'ARTIFACT_UNAVAILABLE',
      cause: expect.any(AggregateError),
    });
    expect(error.details.failures).toEqual([
      { installation: 'extensions/remote', error: offline },
      {
        installation: 'extensions/broken',
        error: expect.objectContaining({ code: 'PLUGIN_INVALID' }),
      },
    ]);
    expect(installedModules(host)).toEqual([]);

    delete modules['broken@1'];
    await platform.deliver({ event: 'startup' });
    expect(installedModules(host)).toEqual(['remote@1', 'broken@1', 'theme@1']);
    expect(load).toHaveBeenCalledTimes(5);
  });

  it('loads the default export of an ES module', async () => {
    const source = 'export default { name: "imported", setup() {} }';
    const reference = `data:text/javascript,${encodeURIComponent(source)}`;
    const { host, platform } = await runningPlatform({ load: importPlugin });
    platform.select({ ...build('imported'), reference });
    await platform.deliver({ event: 'startup' });
    expect(installedModules(host)).toEqual(['imported']);
  });
});

describe('installing', () => {
  it('asks for the configuration whenever it makes or updates an Installation', async () => {
    const received: number[] = [];
    const plugin = definePlugin({
      name: 'markdown',
      configuration: {
        '~standard': {
          version: 1,
          vendor: 'test',
          validate: (input: unknown) =>
            typeof input === 'number'
              ? { value: input }
              : { issues: [{ message: 'The width is a number' }] },
        },
      },
      setup(_context, width: number) {
        received.push(width);
      },
    });
    let width: unknown = 80;
    const { platform } = await runningPlatform({
      load: () => plugin,
      configure: ({ manifest }) => (manifest.name === 'markdown' ? width : undefined),
    });
    platform.select(build('markdown'));
    await platform.deliver({ event: 'startup' });
    width = 'wide';
    platform.select(build('markdown', '2'));
    await expect(platform.deliver({ event: 'startup' })).rejects.toMatchObject({
      code: 'CONFIGURATION_INVALID',
      details: { installations: ['extensions/markdown'] },
    });
    width = 100;
    await platform.deliver({ event: 'startup' });
    expect(received).toEqual([80, 100]);
  });

  it('keeps the running build when its update fails', async () => {
    const failure = new Error('no display');
    const failing: AnyPlugin = {
      name: 'failing',
      setup: () => {
        throw failure;
      },
    };
    const { host, platform } = await runningPlatform({ modules: { 'markdown@2': failing } });
    platform.select(build('markdown'));
    await platform.deliver({ event: 'startup' });
    platform.select(build('markdown', '2'));
    await expect(platform.deliver({ event: 'startup' })).rejects.toMatchObject({
      code: 'TRANSITION_FAILED',
      cause: failure,
    });
    expect(host.diagnostics.get().status).toBe('running');
    expect(platform.diagnostics.get()).toMatchObject([
      { name: 'markdown', selected: { revision: '2' }, installed: { revision: '1' } },
    ]);
  });

  it('prepares a stopped Host without running anything', async () => {
    const host = createHost();
    const setup = vi.fn();
    const { platform } = await runningPlatform({
      host,
      load: () => ({ name: 'markdown', setup }),
    });
    platform.select(build('markdown'));
    await platform.deliver({ event: 'startup' });
    expect(setup).not.toHaveBeenCalled();
    await host.start();
    expect(setup).toHaveBeenCalledOnce();
  });
});

it('lets the application approve a delivery by everything it would do', async () => {
  const Parser = service<string>('platform/parser');
  const outline = definePlugin({
    name: 'outline',
    requires: { parser: optional(Parser) },
    setup() {},
  });
  const parser = definePlugin({
    name: 'parser',
    provides: { parser: Parser },
    setup: () => ({ parser: 'parser' }),
  });
  const host = await runningHost([install('outline', { plugin: outline })]);
  const refusal = new Error('not during a presentation');
  const approve = vi.fn<(changes: Plan['changes']) => Promise<void>>();
  approve.mockRejectedValueOnce(refusal).mockResolvedValue();
  const load = vi.fn(() => parser);
  const { platform } = await runningPlatform({
    load,
    host: {
      ...host,
      async apply(plan, signal) {
        await approve(plan.changes);
        await host.apply(plan, signal);
      },
    },
  });
  platform.select(build('parser'));
  await expect(platform.deliver({ event: 'startup' })).rejects.toBe(refusal);
  expect(installedModules(host)).toEqual(['outline']);
  await platform.deliver({ event: 'startup' });
  expect(installedModules(host)).toEqual(['outline', 'parser']);
  expect(load).toHaveBeenCalledOnce();
  const provider = 'extensions/parser';
  const cause = { contract: 'platform/parser', previousProvider: undefined, provider };
  expect(approve).toHaveBeenLastCalledWith([
    { installation: provider, kind: 'installed' },
    { installation: 'outline', kind: 'restarted', causes: [cause] },
  ]);
});

it('delivers what was selected just before, even while listeners are being told', async () => {
  const { host, platform } = await runningPlatform();
  let delivery: Promise<void> | undefined;
  const stop = platform.diagnostics.subscribe(() => {
    stop();
    platform.select(build('parser'));
    platform.select(build('markdown', '1', { dependencies: { parser: '^1.0.0' } }));
    delivery = platform.deliver({ install: ['markdown'] });
  });
  platform.select(build('theme'));
  await delivery;
  expect(installedModules(host)).toEqual(['parser@1', 'markdown@1']);
});

describe('deliveries at the same time', () => {
  it('load what they have in common once and commit one after the other', async () => {
    const modules = Promise.withResolvers<void>();
    const authorize = vi.fn();
    const load = vi.fn(async (reference: string) => {
      await modules.promise;
      return idle(reference);
    });
    const { host, platform } = await runningPlatform({ authorize, load });
    const dependencies = { parser: '^1.0.0' };
    platform.select(
      build('parser'),
      build('markdown', '1', { dependencies }),
      build('spelling', '1', { dependencies }),
    );
    const deliveries = ['markdown', 'spelling'].map((name) =>
      platform.deliver({ install: [name] }),
    );
    modules.resolve();
    await Promise.all(deliveries);
    expect(installedModules(host)).toEqual(['parser@1', 'markdown@1', 'spelling@1']);
    for (const callback of [authorize, load]) expect(callback).toHaveBeenCalledTimes(3);
  });

  it('do not wait for modules that another one loads', async () => {
    const { host, platform } = await runningPlatform({
      load: (reference) => (reference === 'slow@1' ? new Promise(() => {}) : idle(reference)),
    });
    platform.select(build('slow'), build('markdown'));
    void platform.deliver({ install: ['slow'] });
    await platform.deliver({ install: ['markdown'] });
    expect(installedModules(host)).toEqual(['markdown@1']);
  });

  it('install what is selected when their turn comes', async () => {
    const modules = Promise.withResolvers<void>();
    const { host, platform } = await runningPlatform({
      load: async (reference) => {
        if (reference.endsWith('@1')) await modules.promise;
        return idle(reference);
      },
    });
    platform.select(build('markdown'), build('theme'));
    const delivery = platform.deliver({ event: 'startup' });
    platform.select(build('markdown', '2'));
    platform.deselect('theme');
    modules.resolve();
    await delivery;
    expect(installedModules(host)).toEqual(['markdown@2']);
  });

  it('have nothing to wait for when everything is installed already', async () => {
    const setup = Promise.withResolvers<void>();
    const { platform } = await runningPlatform({
      modules: { 'slow@1': { name: 'slow', setup: () => setup.promise } },
    });
    platform.select(build('markdown'), build('slow'));
    await platform.deliver({ install: ['markdown'] });
    const slow = platform.deliver({ install: ['slow'] });
    await setImmediate();
    await expect(platform.deliver({ install: ['markdown'] })).resolves.toBeUndefined();
    setup.resolve();
    await slow;
  });

  it('have nothing left to commit when an earlier one has done it', async () => {
    const { host, platform } = await runningPlatform();
    platform.select(build('markdown'));
    const first = platform.deliver({ event: 'startup' });
    const second = platform.deliver({ event: 'startup' });
    await first;
    const stopping = host.stop();
    await expect(second).resolves.toBeUndefined();
    await stopping;
  });

  it('do what they were asked, even if the caller reuses its lists', async () => {
    const { host, platform } = await runningPlatform();
    platform.select(build('markdown'), build('theme'));
    const names = ['markdown'];
    const delivery = platform.deliver({ install: names });
    names[0] = 'theme';
    await delivery;
    expect(installedModules(host)).toEqual(['markdown@1']);
  });

  it('leave nothing behind when they have ended', async () => {
    const references: Record<string, WeakRef<object>> = {};
    const { platform } = await runningPlatform({
      configure() {
        const failure = new Error('no settings');
        references['failure'] = new WeakRef(failure);
        throw failure;
      },
    });
    platform.select(build('markdown'));
    // An assertion would keep the error itself.
    await platform.deliver({ event: 'startup' }).catch(() => {});
    expect(references).toHaveProperty('failure');
    await expectCollected(references);
    expect(platform.diagnostics.get()).toMatchObject([{ name: 'markdown', installed: undefined }]);
  });

  it('fail when the application is running a command of its own', async () => {
    const host = createHost();
    const setup = Promise.withResolvers<void>();
    const { platform } = await runningPlatform({
      host,
      load: () => ({ name: 'slow', setup: () => setup.promise }),
    });
    platform.select(build('slow'), build('markdown'));
    await platform.deliver({ install: ['slow'] });
    const start = host.start();
    await expect(platform.deliver({ install: ['markdown'] })).rejects.toMatchObject({
      code: 'HOST_BUSY',
    });
    setup.resolve();
    await start;
  });
});

describe('cancellation', () => {
  const reason = new Error('closed by the user');

  it('ends one delivery while the other still gets the module that both wait for', async () => {
    const modules = Promise.withResolvers<void>();
    const load = vi.fn(async (reference: string) => {
      await modules.promise;
      return idle(reference);
    });
    const { host, platform } = await runningPlatform({ load });
    platform.select(build('markdown'));
    const controller = new AbortController();
    const cancelled = platform.deliver({ event: 'startup' }, controller.signal);
    const delivery = platform.deliver({ event: 'startup' });
    controller.abort(reason);
    await expect(cancelled).rejects.toBe(reason);
    modules.resolve();
    await delivery;
    expect(load).toHaveBeenCalledOnce();
    expect(installedModules(host)).toEqual(['markdown@1']);
  });

  it('ends the wait for an earlier delivery without letting later ones overtake it', async () => {
    const setup = Promise.withResolvers<void>();
    const { host, platform } = await runningPlatform({
      modules: { 'slow@1': { name: 'slow@1', setup: () => setup.promise } },
    });
    platform.select(build('slow'), build('markdown'), build('theme'));
    const slow = platform.deliver({ install: ['slow'] });
    const controller = new AbortController();
    const cancelled = platform.deliver({ install: ['markdown'] }, controller.signal);
    await setImmediate();
    controller.abort(reason);
    await expect(cancelled).rejects.toBe(reason);
    const later = platform.deliver({ install: ['theme'] });
    await setImmediate();
    setup.resolve();
    await Promise.all([slow, later]);
    expect(installedModules(host)).toEqual(['slow@1', 'theme@1']);
  });

  it('brings the previous state back while the Host is changing', async () => {
    const controller = new AbortController();
    const { host, platform } = await runningPlatform({
      modules: {
        'markdown@2': {
          name: 'markdown@2',
          setup({ lifetime }: PluginContext) {
            controller.abort(reason);
            lifetime.signal.throwIfAborted();
          },
        },
      },
    });
    platform.select(build('markdown'));
    await platform.deliver({ event: 'startup' });
    platform.select(build('markdown', '2'));
    const delivery = platform.deliver({ event: 'startup' }, controller.signal);
    await expect(delivery).rejects.toBe(reason);
    expect(host.diagnostics.get()).toMatchObject({ status: 'running', failures: [] });
    expect(installedModules(host)).toEqual(['markdown@1']);
  });
});

it('shows what is selected next to what the Host has installed', async () => {
  const { host, platform } = await runningPlatform();
  const listener = vi.fn();
  const stop = platform.diagnostics.subscribe(listener);
  const rows = () =>
    platform.diagnostics
      .get()
      .map(({ installation, selected, installed }) => [
        installation,
        selected?.revision,
        installed?.revision,
      ]);
  platform.select(build('markdown'));
  expect(rows()).toEqual([['extensions/markdown', '1', undefined]]);
  expect(listener).toHaveBeenCalledOnce();
  await platform.deliver({ event: 'startup' });
  expect(rows()).toEqual([['extensions/markdown', '1', '1']]);
  const shared = platform.diagnostics.get();
  expect(platform.diagnostics.get()).toBe(shared);
  for (const value of [platform.diagnostics, shared, shared[0], shared[0]?.selected])
    expect(value).toSatisfy(Object.isFrozen);
  platform.deselect('markdown');
  expect(rows()).toEqual([['extensions/markdown', undefined, '1']]);
  listener.mockClear();
  await change(host, remove('extensions/markdown'));
  expect(rows()).toEqual([]);
  expect(listener).toHaveBeenCalled();
  stop();
});
