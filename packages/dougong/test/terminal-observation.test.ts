import { afterMilliseconds } from '../../../shared/test-support/deadline';
import { afterEach, expect, it, vi } from 'vitest';
import {
  createHost,
  definePlugin,
  type ChildLifetime,
  type ContributionEntry,
  type HostSnapshot,
  type InstanceSnapshot,
} from '../src';
import { extensionPoint } from 'dougong/contracts';
import { installPlugin } from '../../../shared/test-support/plugins';

afterEach(() => vi.useRealTimers());

it('seals terminal views after delivering the final committed snapshot', async () => {
  const items = extensionPoint<number>('terminal-observation/items');
  let starts = 0;
  const host = createHost();
  await installPlugin(host, {
    name: 'original',
    setup({ contributions }) {
      if (++starts > 1) throw new Error('Restoration failed');
      contributions.add(items, 'item', 1);
    },
  });
  const diagnostics = host.diagnostics;
  const instances = host.instances;
  const contributions = host.contributions(items);
  const snapshots: HostSnapshot[] = [];
  const values: ReadonlyArray<ContributionEntry>[] = [];
  using _diagnosticSubscription = diagnostics.subscribe(() => {
    snapshots.push(diagnostics.get());
  });
  using _contributionSubscription = contributions.subscribe(() => {
    values.push(contributions.get());
  });
  await host.start();
  const original = host.installation('original')!;
  const change = host.change();
  change.replace(original, {
    plugin: definePlugin({
      name: 'replacement',
      setup() {
        throw new Error('Replacement failed');
      },
    }),
  });
  await expect(host.apply(await host.plan(change))).rejects.toMatchObject({
    code: 'HOST_QUARANTINED',
  });

  const final = diagnostics.get();
  expect(final.status).toBe('quarantined');
  expect(instances.get()).toEqual([]);
  expect(snapshots.at(-1)).toBe(final);
  expect(final.error).toBeDefined();
  expect(values.at(-1)).toEqual([]);
  expect(contributions.get()).toBe(values.at(-1));
  expect(() => diagnostics.subscribe(() => {})).toThrow('disposed');
  expect(() => instances.subscribe(() => {})).toThrow('disposed');
  expect(() => contributions.subscribe(() => {})).toThrow('sealed');
  await expect(
    contributions.use({ installation: 'original', key: 'item' }, () => {}),
  ).rejects.toMatchObject({
    code: 'LIFETIME_DISPOSED',
  });
  expect(host.installation('original')).toBe(original);
  expect(original.status).toBe('quarantined');
  expect(final.bindings).toEqual([]);

  for (const point of [items, extensionPoint<number>('terminal-observation/later')]) {
    expect(() => host.contributions(point)).toThrow(
      expect.objectContaining({ code: 'HOST_QUARANTINED' }),
    );
  }
});

it('keeps stopped Host views active across restart', async () => {
  const items = extensionPoint<number>('terminal-observation/restart');
  await using host = createHost();
  await installPlugin(host, {
    name: 'owner',
    setup({ contributions }) {
      contributions.add(items, 'item', 1);
    },
  });
  const diagnostics = host.diagnostics;
  const contributions = host.contributions(items);
  await host.start();
  const first = contributions.get()[0]!;
  await host.stop();
  using _diagnosticSubscription = diagnostics.subscribe(() => {});
  using _contributionSubscription = contributions.subscribe(() => {});
  await host.start();
  expect(diagnostics.get().status).toBe('running');
  expect(contributions.get()).toEqual([{ installation: 'owner', key: 'item' }]);
  expect(contributions.get()[0]).not.toBe(first);
  await expect(
    contributions.use({ installation: 'owner', key: 'item' }, (value) => value),
  ).resolves.toEqual(1);
});

it('delivers late shutdown progress before sealing observation without a new revision', async () => {
  vi.useFakeTimers();
  const shutdownTimeoutMilliseconds = 10;
  const items = extensionPoint<number>('terminal-observation/during-release');
  const release = Promise.withResolvers<void>();
  const report = vi.fn<(error: unknown) => void>();
  const host = createHost({
    shutdownDeadline: afterMilliseconds(shutdownTimeoutMilliseconds),
    onError: report,
  });
  await installPlugin(host, {
    name: 'owner',
    setup({ lifetime, contributions }) {
      contributions.add(items, 'item', 1);
      lifetime.defer(() => release.promise);
    },
  });
  const { diagnostics, instances } = host;
  await host.start();
  const view = host.contributions(items);
  const [entry] = view.get();
  const invoke = vi.fn<(value: number) => void>();
  const stopping = host.stop().catch((error: unknown) => error);
  try {
    await vi.advanceTimersByTimeAsync(shutdownTimeoutMilliseconds);
    expect(await stopping).toMatchObject({ code: 'HOST_QUARANTINED' });
    const committed = diagnostics.get();
    expect(instances.get()).toHaveLength(1);
    expect(() => host.contributions(items)).toThrow(
      expect.objectContaining({ code: 'HOST_QUARANTINED' }),
    );
    expect(view.get()).toEqual([]);
    expect(view.retain(entry!)).toBeUndefined();
    await expect(view.use(entry!, invoke)).rejects.toMatchObject({
      code: 'CONTRIBUTION_UNAVAILABLE',
    });
    const snapshots: ReadonlyArray<InstanceSnapshot>[] = [];
    using _subscription = instances.subscribe(() => {
      snapshots.push(instances.get());
    });
    release.resolve();
    await vi.runAllTimersAsync();
    expect(snapshots.at(-1)).toBe(instances.get());
    expect(instances.get()).toEqual([]);
    expect(diagnostics.get()).toBe(committed);
    expect(() => instances.subscribe(() => {})).toThrow('disposed');
    expect(view.get()).toEqual([]);
    expect(() => view.retain(entry!)).toThrow(
      expect.objectContaining({ code: 'LIFETIME_DISPOSED' }),
    );
    await expect(view.use(entry!, invoke)).rejects.toMatchObject({ code: 'LIFETIME_DISPOSED' });
    expect(invoke).not.toHaveBeenCalled();
    expect(report).not.toHaveBeenCalled();
  } finally {
    release.resolve();
    await vi.runAllTimersAsync();
    await stopping;
  }
});

it('ends observation once a quarantine without a command has released everything', async () => {
  const alarms: Array<() => void> = [];
  const armed = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const reported = Promise.withResolvers<unknown>();
  let session!: ChildLifetime;
  const host = createHost({
    shutdownDeadline(expire) {
      alarms.push(expire);
      armed.resolve();
      return { [Symbol.dispose]() {} };
    },
    onError: reported.resolve,
  });
  await installPlugin(host, {
    name: 'owner',
    setup({ lifetime }) {
      session = lifetime.child('session');
      session.defer(() => release.promise);
    },
  });
  const { diagnostics, instances } = host;
  await host.start();
  const closing = session[Symbol.asyncDispose]().catch((error: unknown) => error);
  await armed.promise;
  alarms[0]!();
  const timeout = await closing;
  release.resolve();
  expect(await reported.promise).toMatchObject({ cause: { errors: [timeout] } });
  await Promise.resolve();
  expect(instances.get()).toEqual([]);
  expect(diagnostics.get().error?.errors).toMatchObject([{ code: 'SHUTDOWN_TIMEOUT' }]);
  expect(() => instances.subscribe(() => {})).toThrow('disposed');
  expect(() => diagnostics.subscribe(() => {})).toThrow('disposed');
});
