import { createHost, definePlugin } from 'dougong';
import { expect, it, vi } from 'vitest';
import { createPlatform, memoryLoader, type RegistrationSnapshot } from '../src/index';
import { add, emptyPlugin, fixture, rowOf, select } from './fixtures';

it('pairs installed origins with stopped, changing and running execution', async () => {
  const preparing = Promise.withResolvers<void>();
  const prepared = Promise.withResolvers<void>();
  const releasing = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  const plugin = definePlugin({
    name: 'sample',
    async setup({ lifetime }) {
      lifetime.defer(async () => {
        releasing.resolve();
        await released.promise;
      });
      preparing.resolve();
      await prepared.promise;
    },
  });
  const { host, platform } = fixture([['stable', plugin]]);
  const registration = await select(platform, 'sample', 'stable');
  await platform.activate([registration]);
  const origin = registration.snapshot?.activeOrigin;
  const snapshots: RegistrationSnapshot[] = [];
  using _subscription = platform.diagnostics.subscribe(() => {
    const snapshot = rowOf(platform.diagnostics.get(), 'sample');
    if (snapshot?.status === 'installed') snapshots.push(snapshot);
  });
  const snapshot = () => rowOf(platform.diagnostics.get(), 'sample');
  let transition: Promise<unknown> | undefined;
  try {
    expect(origin).toBeDefined();
    expect(snapshot()).toMatchObject({
      status: 'installed',
      activeOrigin: origin,
      execution: 'stopped',
      error: undefined,
    });
    transition = host.start();
    await preparing.promise;
    expect(snapshot()).toMatchObject({
      status: 'installed',
      activeOrigin: origin,
      execution: 'changing',
    });
    prepared.resolve();
    await transition;
    expect(snapshot()).toMatchObject({
      status: 'installed',
      activeOrigin: origin,
      execution: 'running',
    });
    transition = host.stop();
    await releasing.promise;
    expect(snapshot()).toMatchObject({
      status: 'installed',
      activeOrigin: origin,
      execution: 'changing',
    });
    released.resolve();
    await transition;
    expect(snapshot()).toMatchObject({
      status: 'installed',
      activeOrigin: origin,
      execution: 'stopped',
    });
    for (const observed of snapshots) {
      expect(observed.activeOrigin).toBe(origin);
      expect(observed.execution).toBeDefined();
      expect(observed.error).toBeUndefined();
    }
  } finally {
    prepared.resolve();
    released.resolve();
    await transition;
    await platform[Symbol.asyncDispose]();
    await host.stop();
  }
});

it('keeps unread activations, Core changes and reused names in one current snapshot', async () => {
  const { host, platform } = fixture([['stable', emptyPlugin('stable')]]);
  await using _host = host;
  await using _platform = platform;
  const stable = await select(platform, 'stable', 'stable');
  const first = await select(platform, 'first', 'missing');
  const second = await select(platform, 'second', 'missing');
  await platform.activate([stable]);
  const before = platform.diagnostics.get();

  for (const registration of [first, second])
    await expect(platform.activate([registration])).rejects.toMatchObject({
      code: 'MODULE_LOAD_FAILED',
    });
  const failed = platform.diagnostics.get();
  expect(rowOf(failed, 'first')).toBe(first.snapshot);
  expect(rowOf(failed, 'second')).toBe(second.snapshot);
  expect(rowOf(failed, 'stable')).toBe(rowOf(before, 'stable'));

  await host.start();
  await expect(platform.activate([second])).rejects.toMatchObject({ code: 'MODULE_LOAD_FAILED' });
  expect(rowOf(platform.diagnostics.get(), 'stable')?.execution).toBe('running');

  await platform.activate([], { remove: [first] });
  const replacement = await select(platform, 'first', 'replacement', { version: '2.0.0' });
  await platform.activate([stable]);
  const current = platform.diagnostics.get();
  expect(rowOf(current, 'first')).toBe(replacement.snapshot);
  expect(rowOf(current, 'first')?.status).toBe('selected');
  expect(rowOf(failed, 'first')?.status).toBe('failed');
});

it("retains a failed selection's diagnostic while removing its metadata", async () => {
  const { platform } = fixture();
  const registration = await select(platform, 'sample', 'missing');
  expect(rowOf(platform.diagnostics.get(), 'sample')).toMatchObject({
    status: 'selected',
    activeOrigin: undefined,
    execution: undefined,
    error: undefined,
  });
  await expect(platform.activate([registration])).rejects.toMatchObject({
    code: 'MODULE_LOAD_FAILED',
  });
  const failed = rowOf(platform.diagnostics.get(), 'sample')!;
  expect(failed).toMatchObject({
    status: 'failed',
    activeOrigin: undefined,
    execution: undefined,
    error: { code: 'MODULE_LOAD_FAILED' },
  });
  expect(Object.isFrozen(failed)).toBe(true);
  expect(rowOf(platform.diagnostics.get(), 'sample')).toBe(failed);
  let removing: RegistrationSnapshot | undefined;
  using _subscription = platform.diagnostics.subscribe(() => {
    const current = rowOf(platform.diagnostics.get(), 'sample');
    if (current?.status === 'removing') removing = current;
  });
  await platform.activate([], { remove: [registration] });
  expect(removing).toMatchObject({
    activeOrigin: undefined,
    execution: undefined,
  });
  expect(removing?.error).toBe(failed.error);
  expect(rowOf(platform.diagnostics.get(), 'sample')).toBeUndefined();
  expect(failed.status).toBe('failed');
  await platform[Symbol.asyncDispose]();
});

it('retains the previous failure during activation and clears it only after commit', async () => {
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  let attempts = 0;
  await using platform = createPlatform({
    id: 'retry',
    host: createHost(),
    apiVersion: '1.0.0',
    async load() {
      if (++attempts === 1) throw new Error('first load failed');
      entered.resolve();
      await resume.promise;
      return emptyPlugin('sample');
    },
  });
  const registration = await select(platform, 'sample', 'module');
  await expect(platform.activate([registration])).rejects.toMatchObject({
    code: 'MODULE_LOAD_FAILED',
  });
  const failed = rowOf(platform.diagnostics.get(), 'sample')!;
  const retry: RegistrationSnapshot[] = [];
  using _subscription = platform.diagnostics.subscribe(() => {
    retry.push(rowOf(platform.diagnostics.get(), 'sample')!);
  });
  const activation = platform.activate([registration]);
  try {
    await entered.promise;
    const activating = rowOf(platform.diagnostics.get(), 'sample')!;
    expect(activating).toMatchObject({
      status: 'activating',
      activeOrigin: undefined,
      execution: undefined,
    });
    expect(activating.error).toBe(failed.error);
  } finally {
    resume.resolve();
    await activation;
  }
  expect(retry.at(-1)).toBe(registration.snapshot);
  const progress = retry.filter((snapshot) => snapshot.status === 'activating');
  expect(progress.length).toBeGreaterThan(0);
  for (const snapshot of progress) expect(snapshot.error).toBe(failed.error);
  expect(rowOf(platform.diagnostics.get(), 'sample')).toMatchObject({
    status: 'installed',
    execution: 'stopped',
    error: undefined,
  });
});

it("preserves a selected revision's failure when its previous execution is quarantined", async () => {
  const plugin = definePlugin({
    name: 'sample',
    setup({ lifetime }) {
      lifetime.defer(() => {
        throw new Error('cleanup failed');
      });
    },
  });
  const { host, platform } = fixture([['stable', plugin]]);
  const registration = await select(platform, 'sample', 'stable');
  await host.start();
  await platform.activate([registration]);
  await platform.select([add(platform, 'sample', 'missing', '2.0.0')]);
  await expect(platform.activate([registration])).rejects.toMatchObject({
    code: 'MODULE_LOAD_FAILED',
  });
  const previousError = registration.snapshot?.error;
  const previousOrigin = registration.snapshot?.activeOrigin;
  expect(previousError).toBeDefined();
  expect(previousOrigin).toBeDefined();
  const snapshots: RegistrationSnapshot[] = [];
  using _subscription = platform.diagnostics.subscribe(() => {
    const snapshot = rowOf(platform.diagnostics.get(), 'sample');
    if (snapshot) snapshots.push(snapshot);
  });
  await expect(host.stop()).rejects.toMatchObject({ code: 'HOST_QUARANTINED' });
  const snapshot = rowOf(platform.diagnostics.get(), 'sample')!;
  expect(snapshot.status).toBe('quarantined');
  expect(snapshot.execution).toBe('quarantined');
  expect(snapshot.error).toBe(previousError);
  expect(snapshot.activeOrigin).toBe(previousOrigin);
  expect(snapshots).toContain(snapshot);
  for (const observed of snapshots) {
    expect(observed.status === 'quarantined').toBe(observed.execution === 'quarantined');
    expect(observed.activeOrigin).toBe(previousOrigin);
    expect(observed.error).toBe(previousError);
  }
});

it('enumerates current command handles independently of historical snapshots', async () => {
  const { platform } = fixture([['module', emptyPlugin('sample')]]);
  const artifact = add(platform, 'sample', 'module');
  const [first] = await platform.select([artifact]);
  const previous = platform.registrations();
  expect(Object.isFrozen(previous)).toBe(true);
  await platform.activate([first]);
  expect(platform.registrations()).toBe(previous);
  await platform.activate([], { remove: [first] });
  const [second] = await platform.select([artifact]);
  expect(previous[0]).toBe(first);
  expect(platform.registrations()[0]).toBe(second);
  expect(second).not.toBe(first);
  await platform[Symbol.asyncDispose]();
  expect(platform.registrations()).toEqual([]);
});

it("does not accept a different artifact name as the selected revision's active origin", async () => {
  const { host, platform } = fixture([['sample', emptyPlugin('sample')]]);
  const sample = await select(platform, 'sample', 'sample');
  await platform.activate([sample]);
  const change = host.change();
  change.replace(sample.installation!, {
    plugin: emptyPlugin('replacement'),
    origin: {
      kind: 'artifact',
      platformId: platform.id,
      revision: sample.selectedArtifact.origin.revision,
      manifest: { name: 'different', version: '1.0.0' },
    },
  });
  await host.apply(await host.plan(change));
  expect(sample.snapshot?.activeOrigin).toBeUndefined();
  expect(platform.preview([sample]).selections[0]?.action).toBe('update');
  await platform.activate([sample]);
  expect(sample.snapshot?.activeOrigin?.manifest.name).toBe('sample');
  await platform[Symbol.asyncDispose]();
});

it('records one immutable diagnostic for selections rejected by the same atomic activation', async () => {
  const message = vi.fn<() => string>(() => 'access denied');
  const failure = Object.defineProperties(new Error(), {
    message: { get: message },
    stack: { value: 'policy' },
  });
  await using platform = createPlatform({
    id: 'batch',
    host: createHost(),
    apiVersion: '1.0.0',
    load: emptyPlugin,
    authorize() {
      throw failure;
    },
  });
  const first = await select(platform, 'first', 'first');
  const second = await select(platform, 'second', 'second');
  await expect(platform.activate([first, second])).rejects.toBe(failure);
  expect(first.snapshot?.error?.message).toBe('access denied');
  expect(second.snapshot?.error).toBe(first.snapshot?.error);
  expect(message).toHaveBeenCalledTimes(1);
});

it('projects selection changes and keeps earlier snapshots of the bound installation', async () => {
  const { host, platform } = fixture([['sample', emptyPlugin('sample')]]);
  try {
    const registration = await select(platform, 'sample', 'sample');
    await platform.activate([registration]);
    const snapshot = () => rowOf(platform.diagnostics.get(), 'sample')!;
    const installed = registration.selectedArtifact;
    const original = snapshot();
    expect(registration.snapshot).toBe(original);
    const origin = original.activeOrigin;
    await platform.select([add(platform, 'sample', 'sample', '2.0.0')]);
    expect(snapshot()).toMatchObject({ status: 'selected', activeOrigin: origin });
    await host.start();
    expect(snapshot().execution).toBe('running');
    await platform.select([installed]);
    expect(snapshot()).toMatchObject({
      status: 'installed',
      execution: 'running',
      activeOrigin: origin,
    });
    expect(registration.snapshot).toBe(snapshot());
    await platform.activate([], { remove: [registration] });
    expect(registration.snapshot).toBeUndefined();
    expect(rowOf(platform.diagnostics.get(), 'sample')).toBeUndefined();
    expect(original).toMatchObject({
      status: 'installed',
      execution: 'stopped',
      activeOrigin: origin,
    });
  } finally {
    await platform[Symbol.asyncDispose]();
    await host.stop();
  }
});

it('reads Registration state inside an earlier Host listener', async () => {
  const host = createHost();
  const observed: Array<readonly [projected: string | undefined, committed: string | undefined]> =
    [];
  using _subscription = host.diagnostics.subscribe(() => {
    const row = rowOf(platform.diagnostics.get(), 'sample');
    if (row) observed.push([row.execution, host.installation(row.id)?.status]);
  });
  await using platform = createPlatform({
    id: 'registration-reader',
    apiVersion: '1.0.0',
    host,
    load: memoryLoader([['sample', emptyPlugin('sample')]]),
  });
  const registration = await select(platform, 'sample', 'sample');
  await platform.activate([registration]);
  await host.start();
  for (const [projected, committed] of observed) expect(projected).toBe(committed);
  expect(observed.map(([projected]) => projected)).toEqual(
    expect.arrayContaining(['stopped', 'changing', 'running']),
  );
  const snapshot = platform.diagnostics.get();
  expect(rowOf(snapshot, 'sample')).toBe(registration.snapshot);
  expect(platform.diagnostics.get()).toBe(snapshot);
  await host.stop();
});
