import { setImmediate } from 'node:timers/promises';
import { describe, expect, it, vi } from 'vitest';
import {
  createCancellation,
  createHost,
  definePlugin,
  type AnyPlugin,
  type CancellationSignal,
} from 'dougong';
import { createPlatform } from '../src';
import { add, emptyPlugin, fixture, rowOf, select, valuePlugin, VALUE } from './fixtures';

describe('selection and activation races', () => {
  it('rejects a late old selection even when the Host revision has not changed', async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    await using host = createHost();
    await using platform = createPlatform({
      id: 'selection',
      host,
      apiVersion: '1.0.0',
      async load(reference: string) {
        if (reference === 'old') {
          entered.resolve();
          await release.promise;
        }
        return valuePlugin('sample', reference === 'old' ? 1 : 2);
      },
    });
    const registration = await select(platform, 'sample', 'old');
    await host.start();
    const before = host.stateRevision;
    const first = platform.activate([registration]);
    const firstResult = first.catch((error: unknown) => error);
    await entered.promise;
    await platform.select([add(platform, 'sample', 'new', '2.0.0')]);
    expect(host.stateRevision).toBe(before);
    expect(await firstResult).toMatchObject({ code: 'SELECTION_SUPERSEDED' });
    await platform.activate([registration]);
    release.resolve();
    await setImmediate();
    expect(await host.use(VALUE, (value) => value.value)).toBe(2);
    expect(registration.snapshot?.activeOrigin?.revision).toBe('2.0.0');
    expect(registration.snapshot?.error).toBeUndefined();
  });

  it("does not cancel another activation's shared dependency load", async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const loaded: string[] = [];
    const host = createHost();
    await using platform = createPlatform({
      id: 'sharing',
      host,
      apiVersion: '1.0.0',
      async load(reference: string, signal: CancellationSignal) {
        loaded.push(reference);
        if (reference === 'dependency') {
          entered.resolve();
          await release.promise;
          signal.throwIfAborted();
        }
        return emptyPlugin(reference);
      },
    });
    const dependency = await select(platform, 'dependency', 'dependency');
    const first = await select(platform, 'first', 'first', { dependencies: { dependency: '*' } });
    const second = await select(platform, 'second', 'second', {
      dependencies: { dependency: '*' },
    });
    const controller = createCancellation();
    const firstRun = platform.activate([first], { signal: controller.signal });
    const firstResult = firstRun.catch((error: unknown) => error);
    await entered.promise;
    const secondRun = platform.activate([second]);
    await setImmediate();
    controller.abort();
    expect(await firstResult).toBe(controller.signal.reason);
    release.resolve();
    await secondRun;
    expect(loaded.filter((reference) => reference === 'dependency')).toHaveLength(1);
    expect(dependency.snapshot?.status).toBe('installed');
    expect(second.snapshot?.status).toBe('installed');
    expect(host.installation(first.id)).toBeUndefined();
  });

  it('coalesces concurrent requests without constructing duplicate generations', async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const setup = vi.fn<() => void>(() => undefined);
    await using host = createHost();
    const load = vi.fn<() => Promise<AnyPlugin>>(async () => {
      entered.resolve();
      await release.promise;
      return definePlugin({ name: 'sample', setup });
    });
    await using platform = createPlatform({
      id: 'concurrent',
      host,
      apiVersion: '1.0.0',
      load,
    });
    const registration = await select(platform, 'sample', 'one');
    await host.start();
    const first = platform.activate([registration]);
    await entered.promise;
    const second = platform.activate([registration]);
    await setImmediate();
    release.resolve();
    await Promise.all([first, second]);
    expect(load).toHaveBeenCalledTimes(1);
    expect(setup).toHaveBeenCalledTimes(1);
  });

  it('can retry immediately after the only waiter cancels a non-cooperative load', async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let calls = 0;
    const host = createHost();
    await using platform = createPlatform({
      id: 'retry',
      host,
      apiVersion: '1.0.0',
      async load() {
        if (++calls === 1) {
          entered.resolve();
          await release.promise;
        }
        return emptyPlugin('sample');
      },
    });
    const registration = await select(platform, 'sample', 'one');
    const controller = createCancellation();
    const first = platform
      .activate([registration], { signal: controller.signal })
      .catch((error: unknown) => error);
    await entered.promise;
    controller.abort();
    expect(await first).toBe(controller.signal.reason);
    await platform.activate([registration]);
    expect(calls).toBe(2);
    expect(registration.snapshot?.status).toBe('installed');
    release.resolve();
    await setImmediate();
    expect(registration.snapshot?.activeOrigin?.revision).toBe('1.0.0');
  });

  it('refuses a new choice while the final activation can call user code', async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const old = definePlugin({
      name: 'sample',
      provides: { value: VALUE },
      async setup() {
        entered.resolve();
        await release.promise;
        return { value: { value: 1 } };
      },
    });
    await using host = createHost();
    await using platform = createPlatform({
      id: 'commit',
      host,
      apiVersion: '1.0.0',
      load(reference: string) {
        return reference === 'old' ? old : valuePlugin('sample', 2);
      },
    });
    const registration = await select(platform, 'sample', 'old');
    await host.start();
    const activation = platform.activate([registration]);
    await entered.promise;
    const next = add(platform, 'sample', 'new', '2.0.0');
    await expect(platform.select([next])).rejects.toMatchObject({ code: 'PLATFORM_BUSY' });
    expect(registration.selectedArtifact.origin.revision).toBe('1.0.0');
    release.resolve();
    await activation;
    await platform.select([next]);
    expect(registration.selectedArtifact.origin.revision).toBe('2.0.0');
    expect(registration.snapshot?.activeOrigin?.revision).toBe('1.0.0');
    expect(await host.use(VALUE, (value) => value.value)).toBe(1);
    await platform.activate([registration]);
    expect(await host.use(VALUE, (value) => value.value)).toBe(2);
  });

  it("cancels handed-off setup and reports Core's restored outcome", async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const plugin = definePlugin({
      name: 'sample',
      async setup() {
        entered.resolve();
        await release.promise;
      },
    });
    await using host = createHost();
    await using platform = createPlatform({
      id: 'late-cancel',
      host,
      apiVersion: '1.0.0',
      load() {
        return plugin;
      },
    });
    const registration = await select(platform, 'sample', 'one');
    const controller = createCancellation();
    await host.start();
    const activation = platform.activate([registration], { signal: controller.signal });
    const outcome = activation.catch((error: unknown) => error);
    await entered.promise;
    controller.abort();
    release.resolve();
    expect(await outcome).toMatchObject({
      code: 'TRANSITION_FAILED',
      details: { outcome: 'restored', phase: 'prepare' },
      cause: controller.signal.reason,
    });
    expect(registration.snapshot?.status).toBe('selected');
    expect(registration.snapshot?.error).toBeUndefined();
    expect(registration.snapshot?.activeOrigin).toBeUndefined();
  });

  it('cancels loading before removal and never commits a late module', async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const setup = vi.fn<() => void>();
    const listed: number[] = [];
    const host = createHost();
    await using platform = createPlatform({
      id: 'remove-load',
      host,
      apiVersion: '1.0.0',
      async load(_reference: string, signal: CancellationSignal) {
        signal.onAbort(() => void listed.push(platform.diagnostics.get().registrations.length));
        entered.resolve();
        await release.promise;
        return definePlugin({ name: 'sample', setup });
      },
    });
    const registration = await select(platform, 'sample', 'one');
    const progress: Array<string | undefined> = [];
    using _subscription = platform.diagnostics.subscribe(() => {
      progress.push(rowOf(platform.diagnostics.get(), 'sample')?.status);
    });
    const activation = platform.activate([registration]).catch((error: unknown) => error);
    await entered.promise;
    await platform.activate([], { remove: [registration] });
    expect(await activation).toMatchObject({ code: 'SELECTION_SUPERSEDED' });
    expect(progress).toEqual(['activating', 'removing', undefined]);
    // The cancelled Loader already sees the state that cancelled it.
    expect(listed).toEqual([0]);
    release.resolve();
    await setImmediate();
    expect(registration.snapshot).toBeUndefined();
    expect(host.installation(registration.id)).toBeUndefined();
    expect(setup).not.toHaveBeenCalled();
  });

  it('reveals the next request on cancellation and supersedes it with its exact selection', async () => {
    const loading = Promise.withResolvers<void>();
    const removing = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    await using platform = createPlatform({
      id: 'overlapping',
      host: createHost(),
      apiVersion: '1.0.0',
      async load(name: string) {
        if (name === 'first') loading.resolve();
        else removing.resolve();
        await release.promise;
        return emptyPlugin(name);
      },
    });
    const first = await select(platform, 'first', 'first');
    const second = await select(platform, 'second', 'second');
    const controller = createCancellation();
    const activate = platform
      .activate([first], { signal: controller.signal })
      .catch((error: unknown) => error);
    await loading.promise;
    const replace = platform
      .activate([second], { remove: [first] })
      .catch((error: unknown) => error);
    try {
      await removing.promise;
      expect(first.snapshot?.status).toBe('activating');
      controller.abort('withdrawn');
      expect(await activate).toBe('withdrawn');
      expect(first.snapshot?.status).toBe('removing');
      expect(rowOf(platform.diagnostics.get(), 'first')).toBe(first.snapshot);
      await platform.select([add(platform, 'first', 'first', '2.0.0')]);
      expect(await replace).toMatchObject({ code: 'SELECTION_SUPERSEDED' });
      expect(first.snapshot?.status).toBe('selected');
      expect(second.snapshot?.status).toBe('selected');
    } finally {
      release.resolve();
    }
  });

  it('supersedes every pending request for a replaced selection and no other', async () => {
    const release = Promise.withResolvers<void>();
    await using platform = createPlatform({
      id: 'superseding',
      host: createHost(),
      apiVersion: '1.0.0',
      async load(name: string) {
        await release.promise;
        return emptyPlugin(name);
      },
    });
    const replaced = await select(platform, 'replaced', 'replaced');
    const other = await select(platform, 'other', 'other');
    const requests = Promise.allSettled([
      platform.activate([replaced]),
      platform.activate([replaced]),
      platform.activate([other]),
    ]);
    await platform.select([add(platform, 'replaced', 'replaced', '2.0.0')]);
    release.resolve();
    const superseded = { status: 'rejected', reason: { code: 'SELECTION_SUPERSEDED' } };
    expect(await requests).toMatchObject([superseded, superseded, { status: 'fulfilled' }]);
    expect(replaced.snapshot?.status).toBe('selected');
    expect(other.snapshot?.status).toBe('installed');
  });

  it('cancels before admission if a loading observer disposes the Platform', async () => {
    const authorize = vi.fn<() => void>();
    const load = vi.fn<() => void>();
    const host = createHost();
    const platform = createPlatform({
      id: 'observer-cancel',
      host,
      apiVersion: '1.0.0',
      load,
      authorize,
    });
    const registration = await select(platform, 'sample', 'one');
    let disposal: Promise<void> | undefined;
    platform.diagnostics.subscribe(() => {
      if (registration.snapshot?.status === 'activating')
        disposal = platform[Symbol.asyncDispose]();
    });
    await expect(platform.activate([registration])).rejects.toMatchObject({ name: 'AbortError' });
    await disposal;
    expect(authorize).not.toHaveBeenCalled();
    expect(load).not.toHaveBeenCalled();
    expect(platform.status).toBe('disposed');
  });

  it('rejects a removed selection handle without touching its replacement', async () => {
    const host = createHost();
    await using platform = createPlatform({
      id: 'identity',
      host,
      apiVersion: '1.0.0',
      load() {
        return emptyPlugin('sample');
      },
    });
    const artifact = add(platform, 'sample', 'one');
    const [first] = await platform.select([artifact]);
    await platform.activate([], { remove: [first] });
    const [second] = await platform.select([artifact]);
    expect(second).not.toBe(first);
    await expect(platform.activate([], { remove: [first] })).rejects.toMatchObject({
      code: 'REGISTRATION_UNAVAILABLE',
    });
    expect(second.snapshot?.status).toBe('selected');
    await platform.activate([second]);
  });

  it('does not silently reload code when Core state changes after a reuse preview', async () => {
    const gate = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    const host = createHost();
    const modules = new Map<string, AnyPlugin>([
      ['dependency', emptyPlugin('dependency')],
      ['root', emptyPlugin('root')],
    ]);
    await using platform = createPlatform({
      id: 'core-change',
      host,
      apiVersion: '1.0.0',
      async load(reference: string) {
        if (reference === 'root') {
          entered.resolve();
          await gate.promise;
        }
        return modules.get(reference);
      },
    });
    const dependency = await select(platform, 'dependency', 'dependency');
    const root = await select(platform, 'root', 'root', { dependencies: { dependency: '*' } });
    await platform.activate([dependency]);
    const activation = platform.activate([root]);
    const result = activation.catch((error: unknown) => error);
    await entered.promise;
    const change = host.change();
    change.replace(dependency.installation!, { plugin: emptyPlugin('dependency') });
    await host.apply(await host.plan(change));
    gate.resolve();
    expect(await result).toMatchObject({ code: 'ACTIVATION_STALE' });
    expect(dependency.snapshot?.activeOrigin).toBeUndefined();
    await platform.activate([root]);
    expect(dependency.snapshot?.activeOrigin?.revision).toBe('1.0.0');
  });

  it('refuses to remove a dependency whose consumer was installed while modules loaded', async () => {
    const gate = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    await using platform = createPlatform({
      id: 'late-consumer',
      host: createHost(),
      apiVersion: '1.0.0',
      async load(name: string) {
        if (name === 'replacement') {
          entered.resolve();
          await gate.promise;
        }
        return emptyPlugin(name);
      },
    });
    const dependency = await select(platform, 'dependency', 'dependency');
    const consumer = await select(platform, 'consumer', 'consumer', {
      dependencies: { dependency: '*' },
    });
    const replacement = await select(platform, 'replacement', 'replacement');
    await platform.activate([dependency]);
    const result = platform
      .activate([replacement], { remove: [dependency] })
      .catch((error: unknown) => error);
    await entered.promise;
    await platform.activate([consumer]);
    gate.resolve();
    expect(await result).toMatchObject({
      code: 'REGISTRATION_DEPENDENCY_INACTIVE',
      details: { dependencyPath: ['consumer', 'dependency'] },
    });
    expect(replacement.installation).toBeUndefined();
    expect(dependency.snapshot?.status).toBe('installed');
  });
});

it.each([true, false])(
  'derives event roots from the selection admitted before it (next matches: %s)',
  async (matches) => {
    const { host, platform } = fixture([
      ['module', emptyPlugin('sample')],
      ['other', emptyPlugin('other')],
    ]);
    const first = await select(platform, 'sample', 'module', {
      activation: matches ? [] : ['open'],
    });
    const replacement = add(platform, 'sample', 'module', '2.0.0', {
      manifest: { name: 'sample', version: '2.0.0', activation: matches ? ['open'] : [] },
    });
    const other = await select(platform, 'other', 'other', { activation: ['open'] });
    expect(platform.preview('open')).toEqual(platform.preview(matches ? [other] : [first, other]));
    await Promise.all([platform.select([replacement]), platform.activate('open')]);
    expect(other.installation).toBeDefined();
    expect(first.snapshot?.activeOrigin?.revision).toBe(matches ? '2.0.0' : undefined);
    expect(host.installation(first.id)).toBe(matches ? first.installation : undefined);
    await platform[Symbol.asyncDispose]();
  },
);

it('withdraws a loaded activation while another activation owns the Core handoff', async () => {
  const admissionEntered = Promise.withResolvers<void>();
  const releaseAdmission = Promise.withResolvers<void>();
  const loading = Promise.withResolvers<void>();
  const releaseLoader = Promise.withResolvers<void>();
  const platform = createPlatform({
    id: 'handoff',
    host: createHost(),
    apiVersion: '1.0.0',
    async load(name: string) {
      if (name === 'queued') {
        loading.resolve();
        await releaseLoader.promise;
      }
      return emptyPlugin(name);
    },
    async authorize({ operation, origin }) {
      if (operation === 'activate' && origin.manifest.name === 'first') {
        admissionEntered.resolve();
        await releaseAdmission.promise;
      }
    },
  });
  const queued = await select(platform, 'queued', 'queued');
  const first = await select(platform, 'first', 'first');
  const controller = createCancellation();
  const attempt = platform
    .activate([queued], { signal: controller.signal })
    .catch((reason: unknown) => reason);
  await loading.promise;
  const applying = platform.activate([first]);
  await admissionEntered.promise;
  releaseLoader.resolve();
  await setImmediate();
  controller.abort('withdrawn');
  try {
    expect(await Promise.race([attempt, setImmediate().then(() => 'blocked')])).toBe('withdrawn');
    expect(queued.snapshot?.status).toBe('selected');
  } finally {
    releaseAdmission.resolve();
    await applying;
    await attempt;
    expect(queued.installation).toBeUndefined();
    await platform[Symbol.asyncDispose]();
  }
});

it.each(['select', 'remove', 'dispose'] as const)(
  "commits the full %s projection before calling a superseded loader's cancellation handler",
  async (command) => {
    const entered = Promise.withResolvers<void>();
    const blocked = Promise.withResolvers<never>();
    const observed: unknown[] = [];
    const platform = createPlatform({
      id: 'projection',
      host: createHost(),
      apiVersion: '1.0.0',
      load(_reference: string, signal: CancellationSignal) {
        signal.onAbort(() => {
          const snapshot = platform.diagnostics.get();
          observed.push({
            status: snapshot.status,
            live: platform
              .registrations()
              .map((registration) => registration.selectedArtifact.origin.revision),
            projected: snapshot.registrations.map(({ selectedOrigin }) => selectedOrigin.revision),
          });
        });
        entered.resolve();
        return blocked.promise;
      },
    });
    const first = await select(platform, 'a', 'a');
    const second = await select(platform, 'b', 'b');
    const attempt = platform.activate([first]).catch((error: unknown) => error);
    try {
      await entered.promise;
      if (command === 'select') await platform.select([add(platform, 'a', 'updated', '2.0.0')]);
      else if (command === 'remove') await platform.activate([], { remove: [first, second] });
      else await platform[Symbol.asyncDispose]();
      await attempt;
      const revisions =
        command === 'remove' ? [] : [command === 'select' ? '2.0.0' : '1.0.0', '1.0.0'];
      expect(observed).toEqual([
        {
          status: command === 'dispose' ? 'disposing' : 'active',
          live: revisions,
          projected: revisions,
        },
      ]);
    } finally {
      blocked.reject(new Error('loader finished late'));
      await platform[Symbol.asyncDispose]();
    }
  },
);

it.each(['revision', 'group', 'quarantine'] as const)(
  'releases obsolete final admission on Host %s',
  async (change) => {
    const entered = Promise.withResolvers<CancellationSignal>();
    const release = Promise.withResolvers<void>();
    const native = definePlugin({
      name: 'native',
      setup({ lifetime }) {
        if (change === 'quarantine')
          lifetime.defer(() => {
            throw new Error('cleanup failed');
          });
      },
    });
    const host = createHost();
    const initial = host.change();
    const group = initial.group('destination');
    initial.install('native', { plugin: native });
    await host.apply(await host.plan(initial));
    await host.start();
    let hold = true;
    const platform = createPlatform({
      id: 'stale-admission',
      group,
      host,
      apiVersion: '1.0.0',
      load: (reference: string) => emptyPlugin(reference),
      authorize({ operation }, signal) {
        if (operation === 'activate' && hold) {
          entered.resolve(signal);
          return release.promise;
        }
        return undefined;
      },
    });
    const target = await select(platform, 'sample', 'sample');
    const before = host.stateRevision;
    const attempt = platform.activate([target]).catch((error: unknown) => error);
    const signal = await entered.promise;
    try {
      let commit;
      if (change === 'group') {
        const removal = host.change();
        removal.removeGroup(group);
        commit = host.apply(await host.plan(removal));
      } else {
        commit = host.stop();
      }
      expect(await commit.catch((error: unknown) => error)).toMatchObject(
        change === 'quarantine'
          ? { code: 'HOST_QUARANTINED' }
          : { stateRevision: host.stateRevision },
      );
      const failure = await Promise.race([attempt, setImmediate().then(() => 'still reserved')]);
      expect(failure).toMatchObject(
        change === 'quarantine'
          ? { code: 'HOST_QUARANTINED', details: { stateRevision: host.stateRevision } }
          : {
              code: 'PLAN_STALE',
              details: { expectedRevision: before, stateRevision: host.stateRevision },
            },
      );
      expect(signal.aborted).toBe(true);
      expect(target.installation).toBeUndefined();
      hold = false;
      const retry = await platform.activate([target]).catch((error: unknown) => error);
      expect(retry).toMatchObject(
        change !== 'revision'
          ? { code: 'PLATFORM_UNAVAILABLE' }
          : { affectedInstallations: [target.id] },
      );
    } finally {
      release.resolve();
      await attempt;
      await platform[Symbol.asyncDispose]();
      if (change === 'group') await host.stop();
    }
  },
);
