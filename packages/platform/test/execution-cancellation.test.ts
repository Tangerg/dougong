import { afterMilliseconds } from '../../../shared/test-support/deadline';
import { setImmediate } from 'node:timers/promises';
import { createCancellation, createHost, definePlugin } from 'dougong';
import { expect, it, vi } from 'vitest';
import { createPlatform, memoryLoader } from '../src/index';
import { emptyPlugin, select } from './fixtures';

it('preserves Core quarantine when cancelled setup does not cooperate', async () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const cleaned = Promise.withResolvers<void>();
  const plugin = definePlugin({
    name: 'sample',
    async setup({ lifetime }) {
      lifetime.defer(() => {
        cleaned.resolve();
      });
      entered.resolve();
      await release.promise;
    },
  });
  const host = createHost({ shutdownDeadline: afterMilliseconds(1), onError() {} });
  const platform = createPlatform({
    id: 'cancellation',
    host,
    apiVersion: '1.0.0',
    load: memoryLoader([['sample', plugin]]),
  });
  const [registration] = await platform.select([
    platform.catalog.add({
      revision: '1',
      manifest: { name: 'sample', version: '1.0.0' },
      reference: 'sample',
    }),
  ]);
  await host.start();
  const controller = createCancellation();
  const activation = platform.activate([registration!], { signal: controller.signal });
  const outcome = activation.catch((error: unknown) => error);
  await entered.promise;
  controller.abort();
  try {
    expect(await outcome).toMatchObject({
      code: 'HOST_QUARANTINED',
      details: { outcome: 'quarantined' },
    });
    expect(host.status).toBe('quarantined');
    expect(host.diagnostics.get().unresolved).toHaveLength(1);
    expect(registration!.snapshot?.activeOrigin).toBeUndefined();
  } finally {
    release.resolve();
    await cleaned.promise;
    await platform[Symbol.asyncDispose]();
  }
});

it('keeps the committed activation when its caller cancels during commit notification', async () => {
  const plugin = definePlugin({ name: 'sample', setup() {} });
  const host = createHost();
  const platform = createPlatform({
    id: 'committed',
    host,
    apiVersion: '1.0.0',
    load: memoryLoader([['sample', plugin]]),
  });
  const [registration] = await platform.select([
    platform.catalog.add({
      revision: '1',
      manifest: { name: 'sample', version: '1.0.0' },
      reference: 'sample',
    }),
  ]);
  await host.start();
  const revision = host.stateRevision;
  const controller = createCancellation();
  const subscription = host.diagnostics.subscribe(() => {
    if (host.stateRevision > revision) controller.abort();
  });
  try {
    const result = await platform.activate([registration!], { signal: controller.signal });
    expect(controller.signal.aborted).toBe(true);
    expect(result?.stateRevision).toBe(host.stateRevision);
    expect(registration!.snapshot?.status).toBe('installed');
    expect(registration!.snapshot?.error).toBeUndefined();
  } finally {
    subscription[Symbol.dispose]();
    await platform[Symbol.asyncDispose]();
    await host.stop();
  }
});

it('does not publish caller cancellation as a selected artifact failure or erase a prior real failure', async () => {
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  let first = true;
  await using platform = createPlatform({
    id: 'retry',
    host: createHost(),
    apiVersion: '1.0.0',
    async load() {
      if (first) {
        first = false;
        throw new Error('invalid module');
      }
      entered.resolve();
      await resume.promise;
      return emptyPlugin('sample');
    },
  });
  const registration = await select(platform, 'sample', 'one');
  await expect(platform.activate([registration])).rejects.toMatchObject({
    code: 'MODULE_LOAD_FAILED',
  });
  const original = registration.snapshot?.error;
  const controller = createCancellation();
  const attempt = platform
    .activate([registration], { signal: controller.signal })
    .catch((error: unknown) => error);
  await entered.promise;
  controller.abort('caller retired');
  expect(await attempt).toBe('caller retired');
  expect(registration.snapshot?.error).toBe(original);
  expect(registration.snapshot?.status).toBe('failed');
  resume.resolve();
  await platform.activate([registration]);
  expect(registration.snapshot?.error).toBeUndefined();
});

it('retains an independent setup failure across a restored cancellation until a successful retry', async () => {
  const failure = new Error('setup failed independently');
  const first = createCancellation();
  const retry = createCancellation();
  let attempt = 0;
  const plugin = definePlugin({
    name: 'sample',
    setup() {
      attempt++;
      if (attempt === 1) {
        first.abort('cancel first');
        throw failure;
      }
      if (attempt === 2) retry.abort('cancel retry');
    },
  });
  await using host = createHost();
  await using platform = createPlatform({
    id: 'setup-retry',
    host,
    apiVersion: '1.0.0',
    load: memoryLoader([['sample', plugin]]),
  });
  const registration = await select(platform, 'sample', 'sample');
  await host.start();
  await expect(platform.activate([registration], { signal: first.signal })).rejects.toMatchObject({
    code: 'TRANSITION_FAILED',
    cause: failure,
  });
  const original = registration.snapshot?.error;
  expect(original?.cause?.message).toBe(failure.message);
  await expect(platform.activate([registration], { signal: retry.signal })).rejects.toMatchObject({
    code: 'TRANSITION_FAILED',
    details: { outcome: 'restored' },
    cause: 'cancel retry',
  });
  expect(registration.snapshot?.status).toBe('failed');
  expect(registration.snapshot?.error).toBe(original);
  await platform.activate([registration]);
  expect(registration.snapshot?.status).toBe('installed');
  expect(registration.snapshot?.error).toBeUndefined();
});

it.each(['validation', 'admission'] as const)(
  'aborting non-cooperative final %s releases the Platform before handing anything to Core',
  async (phase) => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const pause = () => {
      entered.resolve();
      return release.promise;
    };
    const plugin = definePlugin({
      name: 'pending',
      configuration: {
        '~standard': {
          version: 1,
          vendor: 'test',
          async validate(value) {
            if (phase === 'validation') await pause();
            return { value };
          },
        },
      },
      setup() {},
    });
    const host = createHost();
    const platform = createPlatform({
      id: 'preparation',
      host,
      apiVersion: '1.0.0',
      load: (reference: string) => (reference === 'pending' ? plugin : emptyPlugin(reference)),
      authorize({ origin, operation }) {
        if (phase === 'admission' && operation === 'activate' && origin.manifest.name === 'pending')
          return pause();
        return undefined;
      },
    });
    const pending = await select(platform, 'pending', 'pending');
    const controller = createCancellation();
    const attempt = platform
      .activate([pending], { signal: controller.signal })
      .catch((error: unknown) => error);
    await entered.promise;
    controller.abort('withdrawn');
    try {
      expect(await Promise.race([attempt, setImmediate().then(() => 'stuck')])).toBe('withdrawn');
      const independent = await select(platform, 'independent', 'independent');
      await platform.activate([independent]);
      expect(pending.snapshot?.status).toBe('selected');
      expect(pending.snapshot?.error).toBeUndefined();
      expect(independent.snapshot?.status).toBe('installed');
    } finally {
      release.reject(new Error('late preparation failed'));
      await attempt;
      await setImmediate();
      expect(host.installation(pending.id)).toBeUndefined();
      await platform[Symbol.asyncDispose]();
    }
  },
);

it('allows another activation while retired admission is still pending', async () => {
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const load = vi.fn<() => unknown>(() => emptyPlugin('sample'));
  let first = true;
  const platform = createPlatform({
    id: 'retired-load',
    host: createHost(),
    apiVersion: '1.0.0',
    load,
    async authorize({ operation }) {
      if (operation === 'load' && first) {
        first = false;
        started.resolve();
        await resume.promise;
      }
    },
  });
  const registration = await select(platform, 'sample', 'sample');
  const controller = createCancellation();
  const attempt = platform
    .activate([registration], { signal: controller.signal })
    .catch((error: unknown) => error);
  await started.promise;
  controller.abort('retired');
  expect(await attempt).toBe('retired');
  try {
    await platform.activate([registration]);
    expect(registration.snapshot?.status).toBe('installed');
    expect(load).toHaveBeenCalledTimes(1);
  } finally {
    resume.resolve();
    await platform[Symbol.asyncDispose]();
  }
  expect(load).toHaveBeenCalledTimes(1);
});

const callerFailure = new Error('caller withdrew activation');

it.each([
  ['caller', callerFailure],
  ['disposal', expect.objectContaining({ name: 'AbortError' })],
] as const)(
  'keeps the first %s cancellation during activation publication',
  async (first, reason) => {
    const host = createHost();
    const load = vi.fn<(reference: string) => unknown>(() => emptyPlugin('sample'));
    const platform = createPlatform({
      id: 'reentrant-operation-admission',
      host,
      apiVersion: '1.0.0',
      load,
    });
    const registration = await select(platform, 'sample', 'one');
    const caller = createCancellation();
    using linked = createCancellation(caller.signal, createCancellation().signal);
    const { signal } = linked;
    let disposing: Promise<void> | undefined;
    const disposingStatuses: Array<string | undefined> = [];
    using _subscription = platform.diagnostics.subscribe(() => {
      if (platform.status === 'disposing') disposingStatuses.push(registration.snapshot?.status);
      if (platform.status !== 'active' || registration.snapshot?.status !== 'activating') return;
      if (first === 'caller') caller.abort(callerFailure);
      disposing = platform[Symbol.asyncDispose]();
      if (first === 'disposal') caller.abort(callerFailure);
    });

    const outcome = platform.activate([registration], { signal }).then(
      () => ({ status: 'fulfilled' as const }),
      (error: unknown) => ({ status: 'rejected' as const, error }),
    );
    try {
      expect(
        await Promise.race([outcome, setImmediate().then(() => ({ status: 'pending' }))]),
      ).toEqual({
        status: 'rejected',
        error: reason,
      });
      expect(load).not.toHaveBeenCalled();
      expect(disposingStatuses).toContain('activating');
      expect(
        await Promise.race([
          (disposing ?? platform[Symbol.asyncDispose]()).then(() => 'settled'),
          setImmediate().then(() => 'pending'),
        ]),
      ).toBe('settled');
      expect(platform.status).toBe('disposed');
      expect(platform.registrations()).toEqual([]);
      expect(signal.reason).toBe(callerFailure);
    } finally {
      await outcome;
      await platform[Symbol.asyncDispose]();
      await host.stop();
    }
  },
);
