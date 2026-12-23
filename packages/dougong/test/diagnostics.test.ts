import { expect, it, vi } from 'vitest';
import { expectCollected } from '../../../shared/test-support/garbage';
import { installPlugin, stagePlugin } from '../../../shared/test-support/plugins';
import { SnapshotPublisher } from '../src/advanced';
import {
  createHost,
  definePlugin,
  type HostSnapshot,
  type InstanceSnapshot,
  type LifetimeContext,
} from '../src/index';
import { event, extensionPoint, service } from 'dougong/contracts';

it('publishes one starting snapshot before an empty Host commits', async () => {
  await using host = createHost();
  const snapshots: HostSnapshot[] = [];
  using subscription = host.diagnostics.subscribe(() => {
    snapshots.push(host.diagnostics.get());
  });

  await host.start();

  expect(snapshots.map(({ status }) => status)).toEqual(['starting', 'running']);
  expect(host.diagnostics.get()).toBe(snapshots[1]);
  subscription[Symbol.dispose]();
});

it('separates planning from the visible startup transition', async () => {
  await using host = createHost();
  let validating: HostSnapshot | undefined;
  let preparing: HostSnapshot | undefined;
  const plugin = definePlugin({
    name: 'diagnostics.startup',
    configuration: {
      '~standard': {
        version: 1,
        vendor: 'test',
        validate() {
          validating = host.diagnostics.get();
          return { value: undefined };
        },
      },
    },
    setup() {
      preparing = host.diagnostics.get();
    },
  });
  const initial = host.change();
  initial.install('startup', { plugin });
  await host.apply(await host.plan(initial));
  const snapshots: HostSnapshot[] = [];
  using subscription = host.diagnostics.subscribe(() => {
    snapshots.push(host.diagnostics.get());
  });

  await host.start();

  expect(validating).toMatchObject({ status: 'stopped', installations: [], stateRevision: 0 });
  expect(preparing?.status).toBe('starting');
  expect(snapshots.filter(({ status }) => status === 'starting')).toEqual([preparing]);
  expect(host.diagnostics.get().status).toBe('running');
  subscription[Symbol.dispose]();
});

it('reports resource changes on instances and leaves committed diagnostics alone', async () => {
  let scope!: LifetimeContext;
  const host = createHost();
  await installPlugin(host, {
    name: 'a',
    setup({ lifetime }) {
      scope = lifetime;
    },
  });
  expect(host.instances.get()).toEqual([]);
  await host.start();
  const committed = host.diagnostics.get();
  const before = host.instances.get();
  expect(before).toMatchObject([
    { installation: 'a', generation: committed.installations[0]!.generation },
  ]);
  const commits = vi.fn<() => void>();
  const changes = vi.fn<() => void>();
  using _commits = host.diagnostics.subscribe(commits);
  using _changes = host.instances.subscribe(changes);

  const cleanup = scope.defer(() => undefined);
  const after = host.instances.get();
  expect(after).not.toBe(before);
  expect(after[0]!.lifetime.cleanups).toBe(1);
  expect(Object.isFrozen(after)).toBe(true);
  expect(Object.isFrozen(after[0])).toBe(true);
  expect(host.instances.get()).toBe(after);
  await cleanup[Symbol.asyncDispose]();
  expect(host.instances.get()).not.toBe(after);

  expect(changes).toHaveBeenCalled();
  expect(commits).not.toHaveBeenCalled();
  expect(host.diagnostics.get()).toBe(committed);
  expect(Object.isFrozen(committed.installations)).toBe(true);
  await host.stop();
  expect(host.instances.get()).toEqual([]);
});

it('lists every generation the Host still owns while one replaces another', async () => {
  await using host = createHost();
  const observed: Array<readonly [string, number, string]>[] = [];
  const sample = () =>
    observed.push(
      host.instances
        .get()
        .map(({ installation, generation, lifetime }) => [
          installation,
          generation,
          lifetime.phase,
        ]),
    );
  const plugin = (name: string) =>
    definePlugin({
      name,
      setup({ lifetime }) {
        lifetime.defer(sample);
        sample();
      },
    });
  const initial = host.change();
  const target = initial.install('target', { plugin: plugin('original') });
  initial.install('bystander', { plugin: definePlugin({ name: 'bystander', setup() {} }) });
  await host.apply(await host.plan(initial));
  await host.start();
  observed.length = 0;

  const change = host.change();
  change.replace(target, { plugin: plugin('replacement') });
  await host.apply(await host.plan(change));

  expect(observed).toEqual([
    [
      ['target', 1, 'disposing'],
      ['bystander', 1, 'active'],
    ],
    [
      ['bystander', 1, 'active'],
      ['target', 2, 'active'],
    ],
  ]);
});

it('keeps the entries of Instances a borrow does not touch', async () => {
  const value = service<number>('diagnostics/borrowed');
  const host = createHost();
  const change = host.change();
  stagePlugin(change, { name: 'provider', provides: { value }, setup: () => ({ value: 1 }) });
  stagePlugin(change, { name: 'bystander', setup() {} });
  await host.apply(await host.plan(change));
  await host.start();
  const before = host.instances.get();
  const during = await host.use(value, () => host.instances.get());
  expect(during[0]!.lifetime.foreground).toBe(1);
  expect(during[1]).toBe(before[1]);
  expect(host.instances.get()[0]!.lifetime.foreground).toBe(0);
  await host.stop();
});

it('keeps surviving diagnostic rows when an earlier Group is removed', async () => {
  await using host = createHost();
  const plugin = definePlugin({ name: 'member', setup() {} });
  const initial = host.change();
  const first = initial.group('first');
  const second = initial.group('second');
  initial.install('a', { plugin }, first);
  initial.install('b', { plugin }, second);
  await host.apply(await host.plan(initial));
  await host.start();
  const before = host.diagnostics.get();
  const remove = host.change();
  remove.removeGroup(first);
  await host.apply(await host.plan(remove));
  const after = host.diagnostics.get();
  expect(after.installations).toHaveLength(1);
  expect(after.installations[0]).toBe(before.installations[1]);
  expect(after.groups[0]).toBe(before.groups[1]);
  expect(after.groups[0]).not.toBe(second);
});

it('does not transfer a diagnostic row to a new owner with the same id between reads', async () => {
  await using host = createHost();
  const plugin = definePlugin({ name: 'member', setup() {} });
  async function install() {
    const change = host.change();
    const group = change.group('scope');
    change.install('member', { plugin }, group);
    await host.apply(await host.plan(change));
    return group;
  }
  const first = await install();
  const before = host.diagnostics.get();
  const remove = host.change();
  remove.removeGroup(first);
  await host.apply(await host.plan(remove));
  await install();
  const after = host.diagnostics.get();
  expect(after.installations).toEqual(before.installations);
  expect(after.groups).toEqual(before.groups);
  expect(after.installations[0]).not.toBe(before.installations[0]);
  expect(after.groups[0]).not.toBe(before.groups[0]);
});

it('reuses Installation rows across commits that only change Groups', async () => {
  await using host = createHost();
  await installPlugin(host, { name: 'member', setup() {} });
  await host.start();
  const before = host.diagnostics.get();
  const create = host.change();
  const group = create.group('empty');
  await host.apply(await host.plan(create));
  const after = host.diagnostics.get();
  expect(after.groups.map(({ id }) => id)).toEqual(['empty']);
  expect(after.stateRevision).toBe(before.stateRevision + 1);
  expect(after.installations).toBe(before.installations);

  const received: HostSnapshot[] = [];
  using _subscription = host.diagnostics.subscribe(() => {
    received.push(host.diagnostics.get());
  });
  const remove = host.change();
  remove.removeGroup(group);
  await host.apply(await host.plan(remove));
  expect(
    received.map(({ status, stateRevision, groups }) => [status, stateRevision, groups.length]),
  ).toEqual([
    ['changing', after.stateRevision, 1],
    ['running', after.stateRevision + 1, 0],
  ]);
  for (const snapshot of received) expect(snapshot.installations).toBe(after.installations);
});

it('shares unchanged Lifetime branches across borrows and nested resource changes', async () => {
  const value = service<number>('diagnostics/tree');
  let left!: LifetimeContext;
  await using host = createHost();
  await installPlugin(host, {
    name: 'tree',
    provides: { value },
    setup({ lifetime }) {
      left = lifetime.child('left');
      lifetime.child('right').child('leaf');
      return { value: 1 };
    },
  });
  await host.start();
  const read = () => host.instances.get()[0]!.lifetime;
  const initial = read();
  const during = await host.use(value, read);
  expect(during.foreground).toBe(1);
  expect(during.children).toBe(initial.children);
  expect(read().foreground).toBe(0);
  const leaf = left.child('leaf');
  leaf.defer(() => undefined);
  const updated = read();
  expect(updated.children[0]?.children[0]?.cleanups).toBe(1);
  expect(initial.children[0]?.children).toEqual([]);
  expect(updated.children[1]).toBe(initial.children[1]);
  await leaf[Symbol.asyncDispose]();
  expect(read().children[0]?.children).toEqual([]);
  expect(read().children[1]).toBe(initial.children[1]);
  expect(updated.children[0]?.children).toHaveLength(1);
});

it('accumulates independent commits until the next diagnostics read', async () => {
  const value = service<LifetimeContext>('diagnostics/unread');
  await using host = createHost();
  const initial = host.change();
  stagePlugin(initial, {
    name: 'provider',
    provides: { value },
    setup: ({ lifetime }) => ({ value: lifetime }),
  });
  for (const name of ['first', 'second', 'untouched']) stagePlugin(initial, { name, setup() {} });
  await host.apply(await host.plan(initial));
  await host.start();
  const before = host.diagnostics.get();
  const finished = await host.use(value, async (lifetime) => {
    lifetime.defer(() => undefined);
    for (const name of ['first', 'second']) {
      const change = host.change();
      change.replace(host.installation(name)!, {
        plugin: definePlugin({ name, setup() {} }),
        origin: { revision: '2' },
      });
      await host.apply(await host.plan(change));
    }
  });
  const after = host.diagnostics.get();
  expect(finished).toBeUndefined();
  expect(after.stateRevision).toBe(before.stateRevision + 2);
  expect(after.installations[0]).toBe(before.installations[0]);
  expect(host.instances.get()[0]!.lifetime).toMatchObject({ foreground: 0, cleanups: 1 });
  const initialGeneration = before.installations[1]!.generation!;
  expect(after.installations.slice(1, 3)).toMatchObject([
    { id: 'first', origin: { revision: '2' }, generation: initialGeneration + 1 },
    { id: 'second', origin: { revision: '2' }, generation: initialGeneration + 2 },
  ]);
  expect(after.installations[3]).toBe(before.installations[3]);
});

it('releases a removed Installation and its setup data without another diagnostics read', async () => {
  await using host = createHost();
  const value = service<object>('diagnostics/retired');
  async function retire() {
    const payload = {};
    await installPlugin(host, {
      name: 'retired',
      provides: { value },
      setup: () => ({ value: payload }),
    });
    await host.start();
    const installation = host.installation('retired')!;
    expect(host.diagnostics.get().installations[0]?.status).toBe('running');
    await host.use(value, (borrowed) => expect(borrowed).toBe(payload));
    const change = host.change();
    change.remove(installation);
    await host.apply(await host.plan(change));
    return { installation: new WeakRef(installation), payload: new WeakRef(payload) };
  }
  await expectCollected(await retire());
  expect(host.diagnostics.get().installations).toEqual([]);
});

it('publishes committed Host availability only with the matching contribution snapshot', async () => {
  const value = service<number>('audit/committed-value');
  const values = extensionPoint<number>('audit/committed-values');
  const plugin = (current: number) =>
    definePlugin({
      name: 'audit.commit-publication',
      provides: { value },
      setup(context) {
        context.contributions.add(values, 'value', current);
        return { value: current };
      },
    });
  await using host = createHost();
  const initial = host.change();
  initial.install('provider', { plugin: plugin(1) });
  await host.apply(await host.plan(initial));
  const installation = host.installation('provider')!;
  const contributions = host.contributions(values);
  await host.start();
  const observations: Array<readonly [number, number | undefined]> = [];
  const readings: Promise<unknown>[] = [];
  let revision = host.stateRevision;
  using subscription = host.diagnostics.subscribe(() => {
    const snapshot = host.diagnostics.get();
    if (snapshot.status !== 'running' || snapshot.stateRevision === revision) return;
    revision = snapshot.stateRevision;
    readings.push(
      host.use(value, (current) => {
        return contributions.use({ installation: installation.id, key: 'value' }, (entry) => {
          observations.push([current, entry]);
        });
      }),
    );
  });
  const change = host.change();
  change.replace(installation, { plugin: plugin(2) });
  await host.apply(await host.plan(change));
  await Promise.all(readings);
  expect(observations).toEqual([[2, 2]]);
  subscription[Symbol.dispose]();
});

it.each(['startup', 'change'] as const)(
  'publishes failed cleanup ownership with a quarantined Host after %s',
  async (operation) => {
    const cleanup = vi.fn<() => void>(() => {
      throw new Error('audit cleanup failure');
    });
    const original = definePlugin({ name: 'audit.owner', setup() {} });
    const broken = definePlugin({
      name: 'audit.owner',
      setup(context) {
        context.lifetime.defer(cleanup);
        throw new Error('audit setup failure');
      },
    });
    const host = createHost();
    const initial = host.change();
    initial.install('owner', { plugin: operation === 'startup' ? broken : original });
    await host.apply(await host.plan(initial));
    if (operation === 'change') await host.start();
    const observed: Array<readonly [HostSnapshot, ReadonlyArray<InstanceSnapshot>]> = [];
    const sample = () => {
      const snapshot = host.diagnostics.get();
      if (snapshot.status === 'quarantined') observed.push([snapshot, host.instances.get()]);
    };
    using _commits = host.diagnostics.subscribe(sample);
    using _changes = host.instances.subscribe(sample);
    let command: Promise<unknown>;
    if (operation === 'startup') command = host.start();
    else {
      const change = host.change();
      change.replace(host.installation('owner')!, { plugin: broken });
      command = host.apply(await host.plan(change));
    }
    await expect(command).rejects.toMatchObject({ code: 'HOST_QUARANTINED' });
    expect(observed.length).toBeGreaterThan(0);
    for (const [snapshot, instances] of observed) {
      expect(snapshot.installations.every((record) => record.status !== 'running')).toBe(true);
      expect(instances.some((instance) => instance.lifetime.unresolved.length > 0)).toBe(true);
    }
    await expect(host.stop()).rejects.toMatchObject({ code: 'HOST_QUARANTINED' });
    expect(cleanup).toHaveBeenCalledOnce();
  },
);

it('projects sealed descendants before resource withdrawal can notify observers', async () => {
  const notice = event<void>('audit/sealed-lifetime');
  const host = createHost();
  await installPlugin(
    host,
    {
      name: 'audit.sealed-lifetime',
      setup(context) {
        context.events.on(notice, () => undefined);
        context.events.on(notice, () => undefined, context.lifetime.child('child'));
      },
    },
    'owner',
  );
  await host.start();
  // The notification must also replace a view that has already been read.
  expect(host.instances.get()).toMatchObject([{ lifetime: { phase: 'active' } }]);
  const phases: string[] = [];
  const sample = () => {
    if (host.status !== 'stopping') return;
    for (const { lifetime } of host.instances.get())
      phases.push(lifetime.phase, ...lifetime.children.map((child) => child.phase));
  };
  using _commits = host.diagnostics.subscribe(sample);
  using _changes = host.instances.subscribe(sample);
  await host.stop();
  expect(phases.length).toBeGreaterThan(0);
  expect(phases).not.toContain('active');
  expect(host.instances.get()).toEqual([]);
});

it('projects Installation status from the same committed owner as Host diagnostics', async () => {
  const host = createHost();
  await installPlugin(host, { name: 'audit.projection', setup() {} }, 'owner');
  const installation = host.installation('owner')!;
  const observed: Array<readonly [string, string | undefined]> = [];
  using _eager = host.diagnostics.subscribe(() => {
    host.diagnostics.get();
  });
  using _subscription = host.diagnostics.subscribe(() => {
    observed.push([
      installation.status,
      host.diagnostics.get().installations.find((record) => record.id === installation.id)?.status,
    ]);
  });
  await host.start();
  await host.stop();
  expect(observed.length).toBeGreaterThan(0);
  for (const [own, aggregate] of observed) expect(aggregate).toBe(own);
});

it('changes committed Installation state only with the Host revision or status', async () => {
  const value = service<number>('diagnostics/execution-key');
  const working = definePlugin({
    name: 'diagnostics.key',
    provides: { value },
    setup: () => ({ value: 1 }),
  });
  const failing = definePlugin({
    name: 'diagnostics.key',
    provides: { value },
    setup() {
      throw new Error('setup failed');
    },
  });
  await using host = createHost();
  const initial = host.change();
  const installation = initial.install('owner', { plugin: working, origin: { revision: '1' } });
  await host.apply(await host.plan(initial));
  const states = new Map<string, string>();
  const sample = () => {
    const key = `${host.stateRevision} ${host.status}`;
    const state = `${installation.status} ${JSON.stringify(installation.origin)}`;
    expect(states.get(key) ?? state).toBe(state);
    states.set(key, state);
  };
  const replace = async (plugin: typeof working, revision: string) => {
    const change = host.change();
    change.replace(installation, { plugin, origin: { revision } });
    await host.apply(await host.plan(change));
  };
  using _subscription = host.diagnostics.subscribe(sample);

  await host.start();
  await host.use(value, sample);
  await replace(working, '2');
  await expect(replace(failing, '3')).rejects.toMatchObject({ code: 'TRANSITION_FAILED' });
  await host.stop();
  await replace(failing, '4');
  await expect(host.start()).rejects.toMatchObject({ code: 'TRANSITION_FAILED' });
  await expect(host.start()).rejects.toMatchObject({ code: 'TRANSITION_FAILED' });
  sample();

  expect([...states.values()]).toEqual(
    expect.arrayContaining([
      'running {"revision":"1"}',
      'changing {"revision":"2"}',
      'stopped {"revision":"4"}',
      'changing {"revision":"4"}',
    ]),
  );
});

it('keeps dependency and group membership committed while a Plan validates', async () => {
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const capability = service<number>('audit/readiness');
  const provider = definePlugin({
    name: 'audit.provider',
    provides: { value: capability },
    setup: () => ({ value: 1 }),
  });
  const consumer = definePlugin({
    name: 'audit.consumer',
    requires: { value: capability },
    setup() {},
  });
  await using host = createHost();
  const initial = host.change();
  const groupConsumers = initial.group('consumers');
  initial.group('empty', groupConsumers);
  initial.install('provider', { plugin: provider });
  initial.install('consumer', { plugin: consumer }, groupConsumers);
  await host.apply(await host.plan(initial));
  await host.start();
  const revision = host.stateRevision;
  const before = host.diagnostics.get();
  const change = host.change();
  change.replace(host.installation('provider')!, {
    plugin: definePlugin({
      ...provider,
      configuration: {
        '~standard': {
          version: 1,
          vendor: 'audit',
          async validate(): Promise<{ value: void }> {
            entered.resolve();
            await resume.promise;
            return { value: undefined };
          },
        },
      },
    }),
  });
  const planning = host.plan(change);
  await entered.promise;
  expect(host.status).toBe('running');
  expect(host.stateRevision).toBe(revision);
  expect(host.diagnostics.get()).toBe(before);
  expect(await host.use(capability, (value) => value)).toBe(1);
  expect(host.group('empty')?.parentId).toBe('consumers');
  resume.resolve();
  const plan = await planning;
  expect(host.stateRevision).toBe(revision);
  expect(plan.report.impact.map(({ installation }) => installation)).toEqual([
    'provider',
    'consumer',
  ]);
  await host.apply(plan);
  expect(host.stateRevision).toBe(revision + 1);
});

it('materializes only committed declarations during rejected validation', async () => {
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const oldService = service<number>('owned/old');
  const nextService = service<number>('owned/next');
  await using host = createHost();
  await installPlugin(
    host,
    {
      name: 'owned.provider',
      provides: { value: oldService },
      setup: () => ({ value: 1 }),
    },
    'provider',
  );
  await host.start();
  const installation = host.installation('provider')!;
  const revision = host.stateRevision;
  const change = host.change();
  change.replace(installation, {
    plugin: definePlugin({
      name: 'owned.provider',
      provides: { value: nextService },
      configuration: {
        '~standard': {
          version: 1,
          vendor: 'test',
          async validate() {
            entered.resolve();
            await resume.promise;
            return { issues: [{ message: 'rejected' }] };
          },
        },
      },
      setup: () => ({ value: 2 }),
    }),
    configuration: undefined,
  });
  const planning = host.plan(change).catch((error: unknown) => error);
  await entered.promise;
  const snapshot = host.diagnostics.get();
  expect(
    snapshot.installations.find((record) => record.id === installation.id)?.plugin.provides,
  ).toEqual([{ alias: 'value', id: oldService.id }]);
  expect(host.status).toBe('running');
  resume.resolve();
  expect(await planning).toMatchObject({ code: 'CONFIGURATION_INVALID' });
  expect(host.stateRevision).toBe(revision);
  expect(await host.use(oldService, (value) => value)).toBe(1);
});

it('retains an immutable historical snapshot while a removed Installation detaches', async () => {
  const host = createHost();
  await installPlugin(host, { name: 'owned.snapshot', setup() {} }, 'owner');
  await host.start();
  const installation = host.installation('owner')!;
  const previous = host.diagnostics.get();
  const states: string[] = [];
  using _subscription = host.diagnostics.subscribe(() => {
    states.push(installation.status);
  });
  const change = host.change();
  change.remove(installation);
  await host.apply(await host.plan(change));
  expect(states.at(-1)).toBe('removed');
  expect(installation.status).toBe('removed');
  expect(host.diagnostics.get().installations).toEqual([]);
  expect(previous.installations[0]?.status).toBe('running');
  await host.stop();
  expect(installation.status).toBe('removed');
});

it.each(['start', 'apply', 'stop'] as const)(
  'keeps foreign observation failures with their publisher without rejecting a committed Host %s',
  async (operation) => {
    const observerFailure = new Error('external observer failed');
    const foreignReport = vi.fn<(error: unknown) => void>();
    using publisher = new SnapshotPublisher(() => 1, foreignReport);
    using _externalSubscription = publisher.view.subscribe(() => {
      throw observerFailure;
    });
    const report = vi.fn<(error: unknown) => void>();
    const host = createHost({ onError: report });
    if (operation !== 'start') await host.start();
    const previousRevision = host.stateRevision;
    let change: Promise<unknown>;
    const targetStatus = operation === 'stop' ? 'stopped' : 'running';
    let observed = false;
    using _diagnosticsSubscription = host.diagnostics.subscribe(() => {
      if (!observed && host.status === targetStatus && host.stateRevision > previousRevision) {
        observed = true;
        publisher.invalidate();
      }
    });
    if (operation === 'apply') {
      const draft = host.change();
      stagePlugin(draft, { name: 'candidate', setup() {} });
      change = host.apply(await host.plan(draft));
    } else change = host[operation]();
    const outcome = await change.then(
      (value) => ({ status: 'fulfilled', value }),
      (error: unknown) => ({ status: 'rejected', error }),
    );
    expect(host.status).toBe(targetStatus);
    expect(host.stateRevision).toBe(previousRevision + 1);
    await host.stop();
    expect(outcome.status).toBe('fulfilled');
    expect(observed).toBe(true);
    expect(foreignReport).toHaveBeenCalledExactlyOnceWith(observerFailure);
    expect(report).not.toHaveBeenCalled();
  },
);

it('preserves the failed-and-restored outcome while foreign observation failures stay with their publisher', async () => {
  const setupFailure = new Error('candidate failed');
  const observerFailure = new Error('observer failed');
  const report = vi.fn<(error: unknown) => void>();
  const foreignReport = vi.fn<(error: unknown) => void>();
  using publisher = new SnapshotPublisher(() => 1, foreignReport);
  using _externalSubscription = publisher.view.subscribe(() => {
    throw observerFailure;
  });
  const original = definePlugin({ name: 'original', setup() {} });
  const host = createHost({ onError: report });
  const initial = host.change();
  initial.install('target', { plugin: original });
  await host.apply(await host.plan(initial));
  await host.start();
  const before = host.stateRevision;
  let observed = false;
  using _diagnosticsSubscription = host.diagnostics.subscribe(() => {
    if (!observed && host.status === 'running' && host.stateRevision > before) {
      observed = true;
      publisher.invalidate();
    }
  });
  const draft = host.change();
  draft.replace(host.installation('target')!, {
    plugin: definePlugin({
      name: 'broken',
      setup() {
        throw setupFailure;
      },
    }),
  });
  const error = await host.apply(await host.plan(draft)).catch((failure: unknown) => failure);
  expect(host.status).toBe('running');
  expect(host.stateRevision).toBe(before + 1);
  await host.stop();
  expect(error).toMatchObject({
    code: 'TRANSITION_FAILED',
    details: { outcome: 'restored' },
    cause: setupFailure,
  });
  expect(observed).toBe(true);
  expect(foreignReport).toHaveBeenCalledExactlyOnceWith(observerFailure);
  expect(report).not.toHaveBeenCalled();
});
