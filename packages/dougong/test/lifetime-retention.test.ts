import { afterMilliseconds } from '../../../shared/test-support/deadline';
import { whenQuarantineRetains } from '../../../shared/test-support/quarantine';
import { describe, expect, it } from 'vitest';
import { expectCollected } from '../../../shared/test-support/garbage';
import { event, extensionPoint, service } from '../src/contracts/contracts';
import type { Resource } from '../src/lifetime/resource';
import { Lifetime, type ChildLifetime, type LifetimeContext } from '../src/lifetime/lifetime';
import { observe } from '../src/lifetime/observe';
import { Publications } from '../src/lifetime/publications';
import { EventHub } from '../src/events/event-hub';
import type { ContributionView } from '../src/contributions/contribution-view';
import { ContributionRegistry } from '../src/contributions/contribution-registry';
import { createHost } from '../src/execution/host';
import { definePlugin, type InstanceMetadata } from '../src/composition/plugin';
import type { Host } from '../src/execution/host-api';
import { installPlugin, stagePlugin } from '../../../shared/test-support/plugins';

const RESOURCE_COUNT = 64;
const HANDLE_KINDS = [
  'cleanup',
  'interrupt',
  'child',
  'observation',
  'contribution',
  'listener',
  'subscription',
  'task',
  'view',
  'logger',
  'events',
  'contributions',
] as const;
const empty = definePlugin({ name: 'empty', setup() {} });

async function release(resource: Resource) {
  if (Symbol.asyncDispose in resource) await resource[Symbol.asyncDispose]();
  else resource[Symbol.dispose]();
}

describe('lifetime retention', () => {
  it('releases unused handles and logging metadata while active scopes still own listeners and cleanup', async () => {
    let loggedInstance!: WeakRef<InstanceMetadata>;
    await using host = createHost({
      log({ instance }) {
        if (instance) loggedInstance = new WeakRef(instance);
      },
    });
    const notice = event<void>('retention/active-scopes');
    const calls: string[] = [];
    let root!: WeakRef<LifetimeContext>;
    let child!: WeakRef<ChildLifetime>;
    let emit!: () => Promise<void>;
    await installPlugin(host, {
      name: 'scopes',
      setup({ lifetime, events, logger }) {
        logger.info('ready');
        const scope = lifetime.child('request');
        root = new WeakRef(lifetime);
        child = new WeakRef(scope);
        events.on(notice, () => calls.push('listener'), scope);
        emit = () => events.emit(notice);
        scope.defer(() => calls.push('child'));
        lifetime.defer(() => calls.push('root'));
      },
    });
    await host.start();
    await expectCollected({ root, child, loggedInstance });
    await emit();
    expect(calls).toEqual(['listener']);
    await host.stop();
    expect(calls).toEqual(['listener', 'child', 'root']);
  });

  it('does not retain a completed Task payload after rejecting another owner', async () => {
    const owner = new Lifetime({ label: 'task-owner', report() {} });
    const other = new Lifetime({ label: 'other', report() {} });
    try {
      const reference = await rejectedTaskAdoption(owner, other);
      expect(owner.snapshot().tasks).toBe(0);
      expect(other.snapshot().cleanups).toBe(0);
      await expectCollected({ reference: reference });
      expect(other.phase).toBe('active');
    } finally {
      await Promise.all([owner.stop(), other.stop()]);
    }
  });

  it('detaches terminal resources while their parent is still active', async () => {
    const owner = new Lifetime({ label: 'active', report: () => undefined });
    const publications = new Publications();
    const events = new EventHub().scope(owner, publications);
    const registry = new ContributionRegistry(() => undefined);
    const items = extensionPoint<number>('retention/items');
    const contributions = registry.scope(owner, publications, 'owner');
    const view = registry.view<number>(items.id, owner);
    publications.commit();
    const baseline = owner.snapshot();
    const references = await createAndReleaseResources(owner, events, contributions, view);
    expect(owner.snapshot()).toEqual(baseline);
    await expectCollected(references);
    await owner.stop();
  });

  it('drops read-only contribution views while the Host and their subscribers stay live', async () => {
    await using host = createHost();
    const items = extensionPoint<number>('retention/observed');
    let calls = 0;
    function observe() {
      const view = host.contributions(items);
      const unused = host.contributions(extensionPoint('retention/unused'));
      expect(unused.get()).toEqual([]);
      const subscription = view.subscribe(() => {
        calls++;
      });
      return { observed: new WeakRef(view), unused: new WeakRef(unused), subscription };
    }
    const { observed, unused, subscription } = observe();
    await expectCollected({ observed, unused });
    await installPlugin(host, {
      name: 'owner',
      setup({ contributions }) {
        contributions.add(items, 'value', 42);
      },
    });
    await host.start();
    expect(calls).toBe(1);
    subscription[Symbol.dispose]();
    await host.stop();
    expect(calls).toBe(1);
  });

  it('releases the last Store while an application view can still follow the point', async () => {
    const registry = new ContributionRegistry(() => undefined);
    const { reference, view } = await releasedStore(registry);
    await expectCollected({ reference });
    expect(view.get()).toEqual([]);
  });

  it.each(HANDLE_KINDS)(
    'does not retain a Host or payload through a released %s handle',
    async (kind) => {
      const fixture = await retainedHandle(kind);
      await expectCollected(Object.fromEntries(fixture.references));
      expect(fixture.handle).toBeDefined();
    },
  );

  it('does not retain an active Host through a released child scope', async () => {
    const fixture = await releasedChild();
    await expectCollected({ host: fixture.host, root: fixture.root });
    expect(fixture.child.signal.aborted).toBe(true);
    expect(fixture.child.signal.reason).toMatchObject({ name: 'AbortError', stack: undefined });
    expect(Object.isFrozen(fixture.child.signal.reason)).toBe(true);
  });

  it('detaches terminal views and root handles after deferred provider retirement', async () => {
    const fixture = await completedLateRetirement();
    await expectCollected(Object.fromEntries(fixture.references));
    expect(fixture.diagnostics.get().status).toBe('quarantined');
    expect(fixture.instances.get()).toEqual([]);
    expect(fixture.owner.signal.aborted).toBe(true);
    expect(fixture.subscription).toBeDefined();
  });

  it('keeps historical lifetime values without retaining their Host', async () => {
    const fixture = await historicalSnapshot(false);
    await expectCollected({ reference: fixture.reference });
    expect(fixture.instances[0]?.lifetime.phase).toBe('active');
  });

  it('a retained quarantined Host releases setup and configuration while cleanup remains unresolved', async () => {
    const { host, references, group, installations } = await quarantinedDeclarations();
    await expectCollected(references);
    expect(host.group(group.id)).toBe(group);
    for (const installation of installations) {
      expect(host.installation(installation.id)).toBe(installation);
      expect(installation).toMatchObject({ status: 'quarantined', origin: { revision: 'v1' } });
    }
    expect(host.diagnostics.get().installations.map((item) => item.plugin.name)).toEqual([
      'retired',
      'failed',
    ]);
    expect(host.instances.get().map((item) => item.installation)).toEqual(['failed']);
  });

  it('captures historical failures without retaining Error causes or their Host', async () => {
    const fixture = await historicalSnapshot(true);
    await expectCollected({ reference: fixture.reference });
    expect(fixture.snapshot.error).toBeDefined();
  });

  it('collects an abandoned active Host without retained capabilities', async () => {
    const reference = await abandonedHost();
    await expectCollected({ reference: reference });
  });

  it.each([
    { kind: 'diagnostics', afterQuarantine: false },
    { kind: 'diagnostics', afterQuarantine: true },
    { kind: 'instances', afterQuarantine: false },
    { kind: 'instances', afterQuarantine: true },
    { kind: 'contributions', afterQuarantine: false },
  ] as const)(
    'releases execution through a terminal $kind view (created after quarantine: $afterQuarantine)',
    async ({ kind, afterQuarantine }) => {
      const fixture = await terminalView(kind, afterQuarantine);
      await expectCollected(Object.fromEntries(fixture.references));
      expect(fixture.view.get()).toBeDefined();
      fixture.subscription?.[Symbol.dispose]();
    },
  );

  it('releases a retired consumer while both of its Services remain published by the same provider', async () => {
    const first = service<number>('retention/first');
    const second = service<number>('retention/second');
    await using host = createHost();
    await installPlugin(host, {
      name: 'provider',
      provides: { first, second },
      setup: () => ({ first: 1, second: 2 }),
    });
    await host.start();
    async function runConsumer() {
      const consumer = definePlugin({
        name: 'consumer',
        requires: { first, second },
        setup({ dependencies }) {
          expect(dependencies.first + dependencies.second).toBe(3);
        },
      });
      const add = host.change();
      const installation = add.install('consumer', { plugin: consumer });
      await host.apply(await host.plan(add));
      const remove = host.change();
      remove.remove(installation);
      await host.apply(await host.plan(remove));
      return new WeakRef(consumer);
    }
    await expectCollected({ consumer: await runConsumer() });
    expect(await host.use(first, (value) => value)).toBe(1);
  });

  it('does not retain a Host through a removed Installation', async () => {
    const fixture = await removedInstallation();
    await expectCollected({ reference: fixture.reference });
    expect(fixture.installation.status).toBe('removed');
  });

  it.each([true, false])(
    'does not retain a Host through a rejected candidate handle (stack: %s)',
    async (stack) => {
      const fixture = await rejectedCandidate(stack);
      await expectCollected({ reference: fixture.reference });
      expect(fixture.installation.status).not.toBe('running');
      expect(fixture.error).toBeDefined();
    },
  );

  it('does not retain a Host through a removed ownership Group', async () => {
    const fixture = await removedGroup();
    await expectCollected({ reference: fixture.reference });
    expect(fixture.group.id).toBe('parent');
  });

  it('does not grant late Group declarations authority during ancestor removal', async () => {
    const fixture = await lateGroup();
    await expectCollected({ reference: fixture.reference });
    expect(fixture.group.id).toBe('late');
  });

  it.each([false, true])(
    'a pending Installation alone cannot retain the Engine (planned: %s)',
    async (planned) => {
      const fixture = await abandonedInstallation(planned);
      await expectCollected({ reporter: fixture.reporter });
      expect(fixture.installation.status).toBe('pending');
    },
  );

  it('does not retain configuration authority through an unapplied Group declaration', async () => {
    const fixture = unappliedGroup();
    await expectCollected({ reference: fixture.reference });
    expect(fixture.group.id).toBe('unapplied');
  });
});

async function rejectedTaskAdoption(owner: Lifetime, other: Lifetime) {
  const payload = { description: 'completed task result' };
  const task = owner.spawn(() => payload);
  expect(() => other.use(task)).toThrow(TypeError);
  await task.result;
  return new WeakRef(payload);
}

async function createAndReleaseResources(
  owner: Lifetime,
  events: ReturnType<EventHub['scope']>,
  contributions: ReturnType<ContributionRegistry['scope']>,
  view: ContributionView<number>,
) {
  const references: Record<string, WeakRef<object>> = {};
  const remember = <T extends object>(name: string, value: T) => {
    references[name] = new WeakRef(value);
    return value;
  };
  const pending: PromiseLike<unknown>[] = [];
  const notice = event<void>('retention/notice');
  const items = extensionPoint<number>('retention/items');
  for (let index = 0; index < RESOURCE_COUNT; index++) {
    pending.push(remember(`child ${index}`, owner.child(`child-${index}`))[Symbol.asyncDispose]());
    pending.push(
      remember(
        `cleanup ${index}`,
        owner.defer(() => undefined),
      )[Symbol.asyncDispose](),
    );
    remember(`contribution ${index}`, contributions.add(items, `item-${index}`, index))[
      Symbol.dispose
    ]();
    remember(
      `listener ${index}`,
      events.on(notice, () => undefined),
    )[Symbol.dispose]();
    remember(
      `subscription ${index}`,
      view.subscribe(remember(`subscriber ${index}`, () => undefined)),
    )[Symbol.dispose]();
    pending.push(
      remember(
        `task ${index}`,
        owner.spawn(() => undefined),
      ).result,
    );
  }
  await Promise.all(pending);
  return references;
}

async function releasedStore(registry: ContributionRegistry) {
  const owner = new Lifetime({ label: 'store-owner', report: () => undefined });
  const point = extensionPoint<number>('retention/released-store');
  const view = registry.view<number>(point.id);
  const store = registry.store<number>(point.id);
  const reference = new WeakRef(store);
  const publications = new Publications();
  registry.scope(owner, publications, 'owner').add(point, 'item', 1);
  registry.view<number>(point.id, owner).subscribe(() => undefined);
  publications.commit();
  expect(view.get()).toEqual([{ installation: 'owner', key: 'item' }]);
  await owner.stop();
  return { reference, view };
}

async function retainedHandle(kind: (typeof HANDLE_KINDS)[number]) {
  const references = new Map<string, WeakRef<object>>();
  const handles = new Map<string, object>();
  const payload = (name: string) => {
    const value = { name };
    references.set(name, new WeakRef(value));
    return value;
  };
  const point = extensionPoint<object>('retention/payloads');
  const notice = event<void>('retention/payload-notice');
  const plugin = definePlugin({
    name: 'retained',
    requires: { values: point },
    setup(context) {
      const cleanupPayload = payload('cleanup payload');
      handles.set(
        'cleanup',
        context.lifetime.defer(() => {
          void cleanupPayload;
        }),
      );
      const interruptPayload = payload('interrupt payload');
      const interruption = context.lifetime.interrupt(() => {
        void interruptPayload;
      });
      interruption[Symbol.dispose]();
      handles.set('interrupt', interruption);
      const childPayload = payload('child payload');
      const child = context.lifetime.child('child');
      child.signal.onAbort(() => {
        void childPayload;
      });
      child.defer(() => {
        void childPayload;
      });
      handles.set('child', child);
      const observerPayload = payload('observer payload');
      const observed = { get: () => 1, subscribe: () => ({ [Symbol.dispose]() {} }) };
      handles.set(
        'observation',
        observe(context.lifetime, observed, () => {
          void observerPayload;
        }),
      );
      handles.set(
        'contribution',
        context.contributions.add(point, 'payload', payload('contribution payload')),
      );
      const listenerPayload = payload('listener payload');
      handles.set(
        'listener',
        context.events.on(notice, () => {
          void listenerPayload;
        }),
      );
      const subscriberPayload = payload('subscriber payload');
      handles.set(
        'subscription',
        context.dependencies.values.subscribe(() => {
          void subscriberPayload;
        }),
      );
      const taskPayload = payload('task payload');
      const task = context.lifetime.spawn((signal) => {
        signal.onAbort(() => {
          void taskPayload;
        });
      });
      handles.set('task', task);
      handles.set('view', context.dependencies.values);
      handles.set('logger', context.logger);
      handles.set('events', context.events);
      handles.set('contributions', context.contributions);
    },
  });
  const loggerPayload = payload('logger payload');
  const write = () => {
    void loggerPayload;
  };
  const host = createHost({ log: write });
  const initial = host.change();
  initial.install('retained', { plugin });
  await host.apply(await host.plan(initial));
  references.set('Host', new WeakRef(host));
  await host.start();
  const task = handles.get('task') as { result: Promise<void> };
  await task.result;
  await host.stop();
  const handle = handles.get(kind)!;
  return { handle, references };
}

async function releasedChild() {
  let child!: ChildLifetime;
  let root!: WeakRef<LifetimeContext>;
  const host = createHost();
  await installPlugin(host, {
    name: 'child',
    setup({ lifetime }) {
      root = new WeakRef(lifetime);
      child = lifetime.child('released');
    },
  });
  await host.start();
  await release(child);
  return { child, root, host: new WeakRef(host) };
}

async function historicalSnapshot(fail: boolean) {
  let host: Host;
  const plugin = definePlugin({
    name: 'historical',
    setup() {
      if (fail) throw new Error('historical', { cause: host });
    },
  });
  host = createHost();
  const initial = host.change();
  initial.install('historical', { plugin });
  await host.apply(await host.plan(initial));
  await host.start().catch((error) => {
    if (!fail) throw error;
  });
  const snapshot = host.diagnostics.get();
  const instances = host.instances.get();
  await host.stop();
  return { snapshot, instances, reference: new WeakRef(host) };
}

async function quarantinedDeclarations() {
  const host = createHost();
  const change = host.change();
  const group = change.group('extensions');
  const references: Record<string, WeakRef<object>> = {};
  const installations = ['retired', 'failed'].map((name) => {
    const payload = { starts: 0 };
    references[name + ' setup'] = new WeakRef(payload);
    const plugin = definePlugin<{ label: string }>({
      name,
      setup({ lifetime }, configuration) {
        payload.starts++;
        references[name + ' configuration'] = new WeakRef(configuration);
        if (name === 'failed') lifetime.defer(failCleanup);
      },
    });
    return change.install(
      name,
      { plugin, configuration: { label: name }, origin: { revision: 'v1' } },
      group,
    );
  });
  await host.apply(await host.plan(change));
  await host.start();
  const code = await host.stop().then(
    () => undefined,
    (error: unknown) => error instanceof Error && 'code' in error && error.code,
  );
  expect(code).toBe('HOST_QUARANTINED');
  return { host, references, group, installations };
}

function failCleanup() {
  throw new Error('cleanup failed');
}

async function abandonedHost() {
  const host = createHost();
  const initial = host.change();
  initial.install('abandoned', { plugin: empty });
  await host.apply(await host.plan(initial));
  await host.start();
  return new WeakRef(host);
}

async function terminalView(
  kind: 'diagnostics' | 'instances' | 'contributions',
  afterQuarantine: boolean,
) {
  const reporter = () => undefined;
  const payload = { starts: 0 };
  const observerPayload = { notifications: 0 };
  const point = extensionPoint<number>('retention/terminal-view');
  const host = createHost({ onError: reporter });
  await installPlugin(host, {
    name: 'original',
    setup() {
      if (++payload.starts > 1) throw new Error('Restoration failed');
    },
  });
  const read = () => (kind === 'contributions' ? host.contributions(point) : host[kind]);
  let view = afterQuarantine ? undefined : read();
  const subscription = view?.subscribe(() => {
    observerPayload.notifications++;
  });
  await host.start();
  const change = host.change();
  change.replace(host.installation('original')!, {
    plugin: definePlugin({
      name: 'replacement',
      setup() {
        throw new Error('Replacement failed');
      },
    }),
  });
  const failure = await host.apply(await host.plan(change)).then(
    () => false,
    () => true,
  );
  if (!failure || host.status !== 'quarantined' || host.instances.get().length) {
    throw new Error('Expected terminal quarantine with completed release obligations');
  }
  view ??= read();
  return {
    view,
    subscription,
    references: new Map<string, WeakRef<object>>([
      ['Host facade', new WeakRef(host)],
      ['Engine reporter', new WeakRef(reporter)],
      ['plugin payload', new WeakRef(payload)],
      ['subscriber payload', new WeakRef(observerPayload)],
    ]),
  };
}

async function completedLateRetirement() {
  const reporter = () => undefined;
  const payload = { value: 1 };
  const observerPayload = { notifications: 0 };
  const value = service<object>('retention/late-provider');
  const resume = Promise.withResolvers<void>();
  let owner!: LifetimeContext;
  let provided!: WeakRef<object>;
  const host = createHost({ shutdownDeadline: afterMilliseconds(1), onError: reporter });
  const initial = host.change();
  stagePlugin(initial, {
    name: 'provider',
    provides: { value },
    setup({ lifetime }) {
      owner = lifetime;
      const serviceValue = { payload };
      provided = new WeakRef(serviceValue);
      return { value: serviceValue };
    },
  });
  stagePlugin(initial, {
    name: 'consumer',
    requires: { value },
    setup({ lifetime }) {
      lifetime.defer(() => resume.promise);
    },
  });
  await host.apply(await host.plan(initial));
  const { diagnostics, instances } = host;
  const subscription = instances.subscribe(() => {
    observerPayload.notifications++;
  });
  await host.start();
  const failed = await host.stop().then(
    () => false,
    () => true,
  );
  if (!failed || host.status !== 'quarantined') throw new Error('Expected shutdown quarantine');
  const drained = whenQuarantineRetains(host, []);
  resume.resolve();
  await drained;
  return {
    diagnostics,
    instances,
    subscription,
    owner,
    references: new Map<string, WeakRef<object>>([
      ['Host facade', new WeakRef(host)],
      ['Engine reporter', new WeakRef(reporter)],
      ['plugin payload', new WeakRef(payload)],
      ['subscriber payload', new WeakRef(observerPayload)],
      ['provided Service', provided],
    ]),
  };
}

async function removedInstallation() {
  const host = createHost();
  const initial = host.change();
  initial.install('removed', { plugin: empty });
  await host.apply(await host.plan(initial));
  const installation = host.installation('removed')!;
  await host.start();
  const change = host.change();
  change.remove(installation);
  await host.apply(await host.plan(change));
  await host.stop();
  return { installation, reference: new WeakRef(host) };
}

async function rejectedCandidate(stack: boolean) {
  const host = createHost();
  await host.start();
  const change = host.change();
  const installation = change.install('rejected', {
    plugin: definePlugin({
      name: 'rejected',
      setup() {
        const error = new Error('rejected candidate');
        if (!stack) Object.defineProperty(error, 'stack', { value: undefined });
        throw error;
      },
    }),
  });
  const error = await host.apply(await host.plan(change)).catch((error) => String(error));
  await host.stop();
  return { installation, error, reference: new WeakRef(host) };
}

async function removedGroup() {
  const host = createHost();
  const initial = host.change();
  const groupParent = initial.group('parent');
  initial.install('owned', { plugin: empty }, groupParent);
  await host.apply(await host.plan(initial));
  const group = host.group('parent')!;
  await host.start();
  const change = host.change();
  change.removeGroup(group);
  await host.apply(await host.plan(change));
  await host.stop();
  return { group, reference: new WeakRef(host) };
}

async function lateGroup() {
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const host = createHost();
  const initial = host.change();
  const groupParent = initial.group('parent');
  initial.install(
    'owned',
    {
      plugin: definePlugin({
        name: 'late',
        setup({ lifetime }) {
          lifetime.defer(async () => {
            entered.resolve();
            await resume.promise;
          });
        },
      }),
    },
    groupParent,
  );
  await host.apply(await host.plan(initial));
  const parent = host.group('parent')!;
  await host.start();
  const remove = host.change();
  remove.removeGroup(parent);
  const removal = host.apply(await host.plan(remove));
  await entered.promise;
  const late = host.change();
  const group = late.group('late', parent);
  resume.resolve();
  await removal;
  await expect(host.plan(late)).rejects.toThrow('parent');
  await host.stop();
  return { group, reference: new WeakRef(host) };
}

function unappliedGroup() {
  const host = createHost();
  const change = host.change();
  return { group: change.group('unapplied'), reference: new WeakRef(host) };
}

async function abandonedInstallation(planned: boolean) {
  const onError = () => undefined;
  const host = createHost({ onError });
  const change = host.change();
  const installation = change.install('pending', { plugin: empty });
  if (planned) await host.plan(change);
  return { installation, reporter: new WeakRef(onError) };
}

it('keeps stale Plan reports and pending identities without retaining their plugin payload', async () => {
  await using host = createHost();
  const { plan, pending, reference } = await retainedCandidate(host);
  // A separate in-flight validation still holds the old base. It does not own other plans.
  const entered = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const change = host.change();
  change.install('validating', {
    plugin: definePlugin({
      name: 'validating',
      configuration: {
        '~standard': {
          version: 1,
          vendor: 'test',
          async validate() {
            entered.resolve();
            await finish.promise;
            return { value: null };
          },
        },
      },
      setup() {},
    }),
    configuration: null,
  });
  const validation = host.plan(change).then(
    () => undefined,
    (error: unknown) => error,
  );
  await entered.promise;
  await host.start();
  try {
    await expectCollected({ reference: reference });
  } finally {
    finish.resolve();
    expect(await validation).toMatchObject({ code: 'PLAN_STALE' });
  }
  expect(pending.status).toBe('removed');
  expect(plan.report.operations[0]?.id).toBe('candidate');
  await expect(host.apply(plan)).rejects.toMatchObject({ code: 'PLAN_STALE' });
  expect(pending.status).toBe('removed');
  await expect(host.apply(plan)).rejects.toMatchObject({ code: 'PLAN_CONSUMED' });
});

it('lets a retained superseded Plan outlive its Engine and committed plugin', async () => {
  async function retire() {
    const onError = () => {};
    const host = createHost({ onError });
    const payload = { starts: 0 };
    await installPlugin(host, {
      name: 'committed',
      setup() {
        payload.starts++;
      },
    });
    const plan = await host.plan(host.change());
    await host.start();
    await host.stop();
    return { plan, references: { onError: new WeakRef(onError), payload: new WeakRef(payload) } };
  }
  const { plan, references } = await retire();
  await expectCollected(references);
  expect(plan.revisionSignal.reason).toMatchObject({
    code: 'PLAN_STALE',
    details: { expectedRevision: plan.report.baseStateRevision },
  });
});

async function retainedCandidate(host: Host) {
  const payload = { uses: 0 };
  const change = host.change();
  const pending = change.install('candidate', {
    plugin: definePlugin({
      name: 'candidate',
      setup() {
        payload.uses++;
      },
    }),
  });
  return { plan: await host.plan(change), pending, reference: new WeakRef(payload) };
}

async function terminalHandles() {
  const onError = () => undefined;
  const payload = { calls: 0 };
  const host = createHost({ onError });
  const initial = host.change();
  initial.install('owner', {
    plugin: definePlugin({
      name: 'owner',
      setup({ lifetime }) {
        lifetime.defer(() => {
          throw new Error('cleanup failed');
        });
      },
    }),
    origin: { revision: 'v1' },
  });
  await host.apply(await host.plan(initial));
  await host.start();
  const owner = host.installation('owner')!;
  const draft = host.change();
  const unresolved = draft.install('unused', {
    plugin: definePlugin({
      name: 'unused',
      setup() {
        payload.calls++;
      },
    }),
  });
  const failed = await host.stop().then(
    () => false,
    () => true,
  );
  if (!failed || host.status !== 'quarantined') throw new Error('Expected terminal quarantine');
  return {
    owner,
    draft,
    unresolved,
    reporter: new WeakRef(onError),
    payload: new WeakRef(payload),
  };
}

it('a quarantined Installation or pre-quarantine draft cannot retain or advance execution', async () => {
  const fixture = await terminalHandles();
  await expectCollected({ reporter: fixture.reporter, payload: fixture.payload });
  expect(fixture.owner.status).toBe('quarantined');
  expect(fixture.owner.origin).toEqual({ revision: 'v1' });
  expect(fixture.unresolved.status).toBe('removed');
  expect(() => fixture.draft.group('late')).toThrowError(
    expect.objectContaining({ code: 'HOST_QUARANTINED' }),
  );
});

function stalledValidation(entered: () => void, finish: Promise<void>) {
  return definePlugin({
    name: 'stalled',
    configuration: {
      '~standard': {
        version: 1,
        vendor: 'test',
        async validate() {
          entered();
          await finish;
          return { value: null };
        },
      },
    },
    setup() {},
  });
}

async function obsoleteValidation(finish: Promise<void>) {
  const onError = () => undefined;
  const host = createHost({ onError });
  const change = host.change();
  const entered = Promise.withResolvers<void>();
  change.install('stalled', {
    plugin: stalledValidation(entered.resolve, finish),
    configuration: null,
  });
  const planning = host.plan(change).then(
    () => 'issued',
    (error: unknown) => (error instanceof Error ? error.message : 'unknown'),
  );
  await entered.promise;
  await host.start();
  return { planning, reporter: new WeakRef(onError) };
}

it('a stalled validator cannot retain a Host once its revision has ended', async () => {
  const finish = Promise.withResolvers<void>();
  const fixture = await obsoleteValidation(finish.promise);
  try {
    await expectCollected({ reporter: fixture.reporter });
  } finally {
    finish.resolve();
    await fixture.planning;
  }
});
