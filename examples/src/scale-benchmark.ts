import assert from 'node:assert/strict';
import {
  captureConfiguration,
  createHost,
  definePlugin,
  type AnyPlugin,
  type Host,
  type LifetimeContext,
} from 'dougong';
import { event, extensionPoint, service } from 'dougong/contracts';
import { allowPermissions, createPlatform, memoryLoader } from '@dougongjs/platform';
import { batch, computed, signal } from '@dougongjs/reactive';

// Large enough that per-item work which grows with the item count dominates the result.
const count = 2000;

export interface ScaleBenchmark {
  readonly count: number;
  readonly planMilliseconds: number;
  readonly installMilliseconds: number;
  readonly startMilliseconds: number;
  readonly stopMilliseconds: number;
  readonly replacements: number;
  readonly observedReplacementMilliseconds: number;
  readonly groupPairs: number;
  readonly groupMilliseconds: number;
  readonly observedGroupMilliseconds: number;
  readonly activationMilliseconds: number;
  readonly repeatedActivations: number;
  readonly updateMilliseconds: number;
  readonly eventReuseMilliseconds: number;
  readonly reuseMilliseconds: number;
  readonly observedReuseMilliseconds: number;
  readonly observedEmptyActivationMilliseconds: number;
}

function independentPlugins(prefix: string): ReadonlyArray<readonly [string, AnyPlugin]> {
  return Array.from({ length: count }, (_, index) => [
    `${prefix}-${index}`,
    definePlugin({ name: `examples.scale.${prefix}-${index}`, setup() {} }),
  ]);
}

async function measure(operation: () => Promise<unknown>) {
  const started = performance.now();
  await operation();
  return performance.now() - started;
}

async function measureGroupChanges(host: Host, groupPairs: number) {
  const revision = host.stateRevision;
  const groupMilliseconds = await measure(async () => {
    for (let i = 0; i < groupPairs; i++) {
      const create = host.change();
      const group = create.group('empty');
      const created = await host.apply(await host.plan(create));
      assert.equal(created.affectedInstallations.length, 0);
      const remove = host.change();
      remove.removeGroup(group);
      const removed = await host.apply(await host.plan(remove));
      assert.equal(removed.affectedInstallations.length, 0);
    }
  });
  assert.equal(host.stateRevision, revision + 2 * groupPairs);
  assert.equal(host.group('empty'), undefined);
  return groupMilliseconds;
}

async function measureObservedReplacements(host: Host, replacements: number) {
  const before = host.diagnostics.get();
  const target = host.installation(before.installations[0]!.id)!;
  let setups = 0;
  const plugin = definePlugin({
    name: target.id,
    setup() {
      setups++;
    },
  });
  let changing = before;
  let committed = before;
  using _subscription = host.diagnostics.subscribe(() => {
    const snapshot = host.diagnostics.get();
    if (snapshot.status === 'changing') changing = snapshot;
    else committed = snapshot;
  });
  const elapsed = await measure(async () => {
    for (let revision = 1; revision <= replacements; revision++) {
      const change = host.change();
      change.replace(target, { plugin, origin: { revision } });
      const result = await host.apply(await host.plan(change));
      assert.deepEqual(result.affectedInstallations, [target.id]);
      assert.equal(changing.installations[0]!.status, 'changing');
      assert.equal(changing.stateRevision, before.stateRevision + revision - 1);
      assert.equal(committed.stateRevision, before.stateRevision + revision);
      assert.equal(committed.installations[0]!.origin?.revision, revision);
      assert.equal(committed.installations[1], before.installations[1]);
    }
  });
  assert.equal(setups, replacements);
  return elapsed;
}

async function measureHost() {
  await using host = createHost({ name: 'benchmark-scale' });
  const change = host.change();
  for (const [id, plugin] of independentPlugins('installation')) change.install(id, { plugin });
  const started = performance.now();
  const plan = await host.plan(change);
  const planMilliseconds = performance.now() - started;
  const installMilliseconds = await measure(async () => {
    const result = await host.apply(plan);
    assert.equal(result.affectedInstallations.length, count);
  });
  const startMilliseconds = await measure(() => host.start());
  const replacements = 120;
  const observedReplacementMilliseconds = await measureObservedReplacements(host, replacements);
  const stopMilliseconds = await measure(() => host.stop());
  const groupPairs = 120;
  const groupMilliseconds = await measureGroupChanges(host, groupPairs);
  const { installations } = host.diagnostics.get();
  let notifications = 0;
  using _subscription = host.diagnostics.subscribe(() => {
    assert.equal(host.diagnostics.get().installations, installations);
    notifications++;
  });
  const observedGroupMilliseconds = await measureGroupChanges(host, groupPairs);
  assert.equal(notifications, groupPairs * 4);
  return {
    planMilliseconds,
    installMilliseconds,
    startMilliseconds,
    stopMilliseconds,
    replacements,
    observedReplacementMilliseconds,
    groupPairs,
    groupMilliseconds,
    observedGroupMilliseconds,
  };
}

async function measureActivation() {
  await using host = createHost({ name: 'benchmark-activation' });
  await host.start();
  const plugins = independentPlugins('registration');
  await using platform = createPlatform({
    id: 'benchmark',
    host,
    apiVersion: '1.0.0',
    authorize: allowPermissions([]),
    load: memoryLoader(plugins),
  });
  const registrations = await platform.select(
    plugins.map(([reference, plugin]) =>
      platform.catalog.add({
        revision: '1',
        manifest: { name: plugin.name, version: '1.0.0', activation: ['startup', reference] },
        reference,
      }),
    ),
  );
  const activationMilliseconds = await measure(() => platform.activate('startup'));
  const repeatedActivations = 120;
  const registration = registrations.at(-1)!;
  const original = registration.selectedArtifact;
  const update = platform.catalog.add({
    revision: '2',
    reference: original.reference,
    manifest: { ...original.origin.manifest },
  });
  const updateMilliseconds = await measure(async () => {
    for (let index = 0; index < repeatedActivations; index++) {
      const selected = index % 2 === 0 ? update : original;
      await platform.select([selected]);
      const result = await platform.activate([registration]);
      assert.deepEqual(result?.affectedInstallations, [registration.id]);
      assert.equal(registration.snapshot?.activeOrigin, selected.origin);
    }
  });
  const revision = host.stateRevision;
  const eventReuseMilliseconds = await measure(async () => {
    for (let index = 0; index < repeatedActivations; index++) {
      const { selections } = platform.preview(original.reference);
      assert.equal(selections.length, 1);
      assert.equal(selections[0]!.registrationId, registration.id);
      assert.equal(selections[0]!.action, 'reuse');
      assert.equal(await platform.activate(original.reference), undefined);
    }
  });
  const reactivate = async () => {
    for (let index = 0; index < repeatedActivations; index++) {
      const registration = registrations[index % registrations.length]!;
      assert.equal(await platform.activate([registration]), undefined);
    }
  };
  const reuseMilliseconds = await measure(reactivate);
  let notifications = 0;
  using _subscription = platform.diagnostics.subscribe(() => {
    const registration = registrations[Math.floor(notifications / 2) % registrations.length]!;
    const snapshot = platform.diagnostics.get().registrations[registration.name];
    assert.equal(snapshot, registration.snapshot);
    assert.equal(snapshot?.status, notifications % 2 === 0 ? 'activating' : 'installed');
    notifications++;
  });
  const observedReuseMilliseconds = await measure(reactivate);
  assert.equal(notifications, 2 * repeatedActivations);
  const before = platform.diagnostics.get();
  const observedEmptyActivationMilliseconds = await measure(async () => {
    for (let index = 0; index < repeatedActivations; index++) {
      assert.equal(await platform.activate([]), undefined);
      assert.equal(platform.diagnostics.get(), before);
    }
  });
  assert.equal(notifications, 2 * repeatedActivations);
  assert.equal(host.stateRevision, revision);
  return {
    activationMilliseconds,
    repeatedActivations,
    updateMilliseconds,
    eventReuseMilliseconds,
    reuseMilliseconds,
    observedReuseMilliseconds,
    observedEmptyActivationMilliseconds,
  };
}

export async function benchmarkScale(): Promise<ScaleBenchmark> {
  return Object.freeze({
    count,
    ...(await measureHost()),
    ...(await measureActivation()),
  });
}

export function benchmarkConfiguration(items: number, snapshots: number) {
  const values = Array.from({ length: items }, (_, index) => index);
  const started = performance.now();
  for (let index = 0; index < snapshots; index++) {
    values[0] = index;
    const snapshot = captureConfiguration(values);
    assert.ok(Array.isArray(snapshot));
    assert.equal(snapshot.length, items);
    assert.equal(snapshot[0], index);
    assert.equal(snapshot.at(-1), items - 1);
    assert.ok(Object.isFrozen(snapshot));
  }
  return performance.now() - started;
}

export async function benchmarkScopedListeners(scopeCount: number, shape: 'siblings' | 'chain') {
  await using host = createHost({ name: 'benchmark-scopes' });
  const probe = event<void>('examples/benchmark/probe');
  const result = service<() => Promise<number>>('examples/benchmark/scoped-result');
  const plugin = definePlugin({
    name: 'examples.benchmark.scopes',
    provides: { result },
    setup({ events, lifetime }) {
      let parent: LifetimeContext = lifetime;
      const children = Array.from({ length: scopeCount }, () => {
        const child = parent.child('item');
        if (shape === 'chain') parent = child;
        return child;
      });
      let delivered = 0;
      const listener = () => {
        delivered++;
      };
      const started = performance.now();
      for (const child of children) events.on(probe, listener, child);
      const elapsed = performance.now() - started;
      return {
        async result() {
          await events.emit(probe);
          assert.equal(delivered, scopeCount);
          return elapsed;
        },
      };
    },
  });
  const change = host.change();
  change.install('scopes', { plugin });
  await host.apply(await host.plan(change));
  await host.start();
  return await host.use(result, (read) => read());
}

export async function benchmarkLifetimeDiagnostics(
  scopes: number,
  cleanups: number,
  borrows: number,
) {
  await using host = createHost({ name: 'benchmark-diagnostics' });
  const value = service<number>('examples/benchmark/borrow');
  const change = host.change();
  change.install('provider', {
    plugin: definePlugin({
      name: 'examples.benchmark.diagnostics',
      provides: { value },
      setup({ lifetime }) {
        for (let i = 0; i < scopes; i++) lifetime.child('item');
        for (let i = 0; i < cleanups; i++) lifetime.defer(() => undefined);
        return { value: 1 };
      },
    }),
  });
  await host.apply(await host.plan(change));
  await host.start();
  const read = () => host.diagnostics.get().installations[0]!.lifetime!;
  const initial = read();
  assert.equal(initial.children.length, scopes);
  assert.ok(initial.cleanups >= cleanups);
  let notifications = 0;
  let foreground = 0;
  using _subscription = host.diagnostics.subscribe(() => {
    const snapshot = read();
    assert.equal(snapshot.children.length, scopes);
    assert.equal(snapshot.cleanups, initial.cleanups);
    foreground += snapshot.foreground;
    notifications++;
  });
  let total = 0;
  const elapsed = await measure(async () => {
    for (let i = 0; i < borrows; i++) total += await host.use(value, (n) => n);
  });
  assert.equal(total, borrows);
  assert.equal(notifications, borrows * 2);
  assert.equal(foreground, borrows);
  return elapsed;
}

export function benchmarkObservedReads(inputCount: number, readCount: number) {
  const inputs = Array.from({ length: inputCount }, () => signal(1));
  const total = computed(() => inputs.reduce((sum, [input]) => sum + input.get(), 0));
  const [, setUnrelated] = signal(0);
  let observed: number | undefined;
  using _subscription = total.subscribe(() => {
    observed = total.get();
  });
  assert.equal(total.get(), inputCount);
  let checksum = 0;
  const started = performance.now();
  for (let revision = 1; revision <= readCount; revision++) {
    setUnrelated(revision);
    checksum += total.get();
  }
  const elapsed = performance.now() - started;
  assert.equal(checksum, inputCount * readCount);
  assert.equal(observed, undefined);
  const [first] = inputs;
  assert.ok(first);
  const [, setFirst] = first;
  setFirst(2);
  assert.equal(observed, inputCount + 1);
  return elapsed;
}

export function benchmarkRepeatedReads(width: number, writes: number) {
  const [revision, setRevision] = signal(0);
  const inputs = Array.from({ length: width }, () => signal(1)[0]);
  const total = computed(() => {
    const start = revision.get();
    let sum = 0;
    for (const input of inputs) {
      if (input.get() > 0) sum += input.get();
    }
    return start + sum + revision.get();
  });
  let checksum = 0;
  using _subscription = total.subscribe(() => {
    checksum += total.get();
  });
  const started = performance.now();
  for (let step = 1; step <= writes; step++) setRevision(step);
  const elapsed = performance.now() - started;
  assert.equal(checksum, writes * (width + writes + 1));
  return elapsed;
}

export function benchmarkBranchSwitches(width: number, switches: number) {
  const inputs = Array.from({ length: width }, () => signal(1));
  const total = computed(() => inputs.reduce((sum, [input]) => sum + input.get(), 0));
  const left = computed(() => total.get() + 1);
  const right = computed(() => total.get() + 2);
  const [useRight, select] = signal(false);
  const selected = computed(() => (useRight.get() ? right : left).get());
  let deliveries = 0;
  using _subscription = selected.subscribe(() => {
    deliveries++;
    assert.equal(selected.get(), width + 1 + (deliveries % 2));
  });
  const started = performance.now();
  for (let index = 0; index < switches; index++) select(index % 2 === 0);
  const elapsed = performance.now() - started;
  assert.equal(deliveries, switches);
  return elapsed;
}

export function benchmarkConvergingBranches(width: number, writes: number) {
  const [input, setInput] = signal(0);
  const branches = Array.from({ length: width }, (_, index) => computed(() => input.get() + index));
  const outputs = Array.from({ length: width }, () =>
    computed(() => branches.reduce((sum, branch) => sum + branch.get(), 0)),
  );
  let checksum = 0;
  const subscriptions = outputs.map((output) =>
    output.subscribe(() => {
      checksum += output.get();
    }),
  );
  const started = performance.now();
  for (let step = 1; step <= writes; step++) setInput(step);
  const elapsed = performance.now() - started;
  for (const subscription of subscriptions) subscription[Symbol.dispose]();
  const meanBranch = (writes + 1) / 2 + (width - 1) / 2;
  assert.equal(checksum, writes * width * width * meanBranch);
  return elapsed;
}

export function benchmarkStableProjection(width: number, writes: number) {
  const [input, write] = signal(0);
  const parity = computed(() => input.get() % 2);
  let notifications = 0;
  const subscriptions = Array.from({ length: width }, (_, index) =>
    computed(() => parity.get() + index).subscribe(() => {
      notifications++;
    }),
  );
  const started = performance.now();
  for (let step = 1; step <= writes; step++) write(step * 2);
  const elapsed = performance.now() - started;
  assert.equal(notifications, 0);
  write(1);
  assert.equal(notifications, width);
  for (const subscription of subscriptions) subscription[Symbol.dispose]();
  return elapsed;
}

export function benchmarkBatchedWrites(
  topology: 'signal' | 'independent' | 'shared',
  width: number,
  batches: number,
  writes: number,
) {
  const [input, setInput] = signal(0);
  const shared = topology === 'shared' ? computed(() => input.get() * 2) : undefined;
  let notifications = 0;
  let checksum = 0;
  const subscriptions = Array.from({ length: width }, (_, index) => {
    const output =
      topology === 'signal'
        ? input
        : computed(() => (shared ? shared.get() : input.get() * 2) + index);
    return output.subscribe(() => {
      notifications++;
      checksum += output.get();
    });
  });
  const started = performance.now();
  for (let step = 0; step < batches; step++) {
    batch(() => {
      for (let offset = 1; offset <= writes; offset++) setInput(step * writes + offset);
    });
  }
  const elapsed = performance.now() - started;
  for (const subscription of subscriptions) subscription[Symbol.dispose]();
  assert.equal(notifications, width * batches);
  const meanInput = (writes * (batches + 1)) / 2;
  const meanOutput = topology === 'signal' ? meanInput : meanInput * 2 + (width - 1) / 2;
  assert.equal(checksum, width * batches * meanOutput);
  return elapsed;
}

export async function benchmarkContributionUpdates(entryCount: number, updateCount: number) {
  await using host = createHost({ name: 'benchmark-contributions' });
  const point = extensionPoint<number>('examples/benchmark/items');
  const update = service<(value: number) => void>('examples/benchmark/update');
  const change = host.change();
  change.install('producer', {
    plugin: definePlugin({
      name: 'examples.benchmark.contributions',
      provides: { update },
      setup({ contributions }) {
        const active = contributions.add(point, 'active', 0);
        for (let index = 1; index < entryCount; index++) contributions.add(point, String(index), 0);
        return { update: active.update };
      },
    }),
  });
  await host.apply(await host.plan(change));
  await host.start();
  const view = host.contributions(point);
  const before = view.get();
  let notifications = 0;
  using _subscription = view.subscribe(() => {
    notifications++;
  });
  const elapsed = await host.use(update, (write) => {
    const started = performance.now();
    for (let revision = 1; revision <= updateCount; revision++) write(revision);
    return performance.now() - started;
  });
  assert.equal(before.length, entryCount);
  assert.equal(notifications, updateCount);
  assert.notEqual(view.get(), before);
  assert.deepEqual(view.get(), before);
  assert.equal(
    await view.use({ installation: 'producer', key: 'active' }, (value) => value),
    updateCount,
  );
  return elapsed;
}
