import { setImmediate } from 'node:timers/promises';
import {
  createCancellation,
  createHost,
  definePlugin,
  type AnyPlugin,
  type CancellationSignal,
} from 'dougong';
import { expect, it } from 'vitest';
import { expectCollected } from '../../../shared/test-support/garbage';
import { createPlatform } from '../src/index';
import { add, emptyPlugin, hostWithSubscription, select } from './fixtures';

it('detaches terminal handles, diagnostic views and historical failures from live capabilities', async () => {
  const fixture = await createDetachedViews();
  await expectCollected(fixture.references);
  expect(fixture.registration.snapshot).toBeUndefined();
  expect(fixture.snapshot?.status).toBe('failed');
  expect(fixture.diagnostics.get().status).toBe('disposed');
  fixture.subscription[Symbol.dispose]();
});

async function createDetachedViews() {
  const host = createHost();
  const load = () => {
    throw new Error('historical failure', { cause: host });
  };
  const platform = createPlatform({
    id: 'retention',
    apiVersion: '1.0.0',
    load,
    host: hostWithSubscription(host, (listener) => {
      const subscription = host.diagnostics.subscribe(listener);
      return { host, [Symbol.dispose]: () => subscription[Symbol.dispose]() };
    }),
  });
  const registration = await select(platform, 'sample', 'unused');
  await platform.activate([registration]).catch(() => undefined);
  const diagnostics = platform.diagnostics;
  const snapshot = diagnostics.get().registrations.sample;
  const subscription = diagnostics.subscribe(() => {
    void host;
    void load;
    void platform;
  });
  const references = {
    host: new WeakRef(host),
    load: new WeakRef(load),
    platform: new WeakRef(platform),
  };
  await platform[Symbol.asyncDispose]();
  return { registration, diagnostics, subscription, snapshot, references };
}

const preparationPhases = ['load', 'module', 'validation', 'activate'] as const;

it.each(preparationPhases)(
  'terminal Platform releases its artifact and ports despite abandoned %s that never settles',
  async (phase) => {
    const pending = Promise.withResolvers<never>();
    await expectCollected(await abandonPreparation(phase, pending.promise));
    pending.reject(new Error('late'));
  },
);

async function abandonPreparation(
  phase: (typeof preparationPhases)[number],
  pending: Promise<never>,
) {
  const entered = Promise.withResolvers<void>();
  const stall = () => {
    entered.resolve();
    return pending;
  };
  const logger = () => {};
  const host = createHost({ log: logger });
  const load = (_reference: object, signal: CancellationSignal) => {
    signal.onAbort(() => false);
    if (phase === 'module') return stall();
    return definePlugin({
      name: 'example',
      configuration: {
        '~standard': {
          version: 1,
          vendor: 'test',
          validate: (input) => (phase === 'validation' ? stall() : { value: input }),
        },
      },
      setup() {},
    });
  };
  const reference = {};
  const platform = createPlatform({
    id: 'retention',
    apiVersion: '1.0.0',
    host,
    load,
    authorize({ operation }, signal) {
      signal.onAbort(() => false);
      return phase === operation ? stall() : undefined;
    },
  });
  const [chosen] = await platform.select([
    platform.catalog.add({
      revision: 'v1',
      manifest: { name: 'example', version: '1.0.0' },
      reference,
    }),
  ]);
  const activation = platform.activate([chosen]).catch((error: unknown) => error);
  await entered.promise;
  await platform[Symbol.asyncDispose]();
  expect(await activation).toMatchObject({ name: 'AbortError' });
  expect(host.installation(chosen.id)).toBeUndefined();
  return {
    logger: new WeakRef(logger),
    reference: new WeakRef(reference),
    load: new WeakRef(load),
    host: new WeakRef(host),
    platform: new WeakRef(platform),
  };
}

it('lets a live Host release a disposed Platform', async () => {
  const host = createHost();
  async function dispose() {
    const platform = createPlatform({ id: 'released', apiVersion: '1.0.0', host, load() {} });
    await platform[Symbol.asyncDispose]();
    return { platform: new WeakRef(platform) };
  }
  await expectCollected(await dispose());
  expect(host.status).toBe('stopped');
});

it.each(['reselection', 'disposal'] as const)(
  'retained delivery signals and receipts release their owners after %s',
  async (mode) => {
    async function cancel() {
      const entered = Promise.withResolvers<CancellationSignal>();
      const finish = Promise.withResolvers<AnyPlugin>();
      const host = createHost();
      const reference = { revision: 1 };
      const load = (_reference: typeof reference, signal: CancellationSignal) => {
        entered.resolve(signal);
        return finish.promise;
      };
      const platform = createPlatform({ id: 'library', host, apiVersion: '1.0.0', load });
      const chosen = await select(platform, 'sample', reference);
      const receipt = platform.activate([chosen]).catch((error: unknown) => error);
      const delivery = await entered.promise;
      if (mode === 'reselection')
        await platform.select([add(platform, 'sample', { revision: 2 }, '2.0.0')]);
      await platform[Symbol.asyncDispose]();
      finish.resolve(emptyPlugin('sample'));
      return {
        reason: await receipt,
        delivery,
        references: {
          platform: new WeakRef(platform),
          host: new WeakRef(host),
          load: new WeakRef(load),
          reference: new WeakRef(reference),
        },
      };
    }
    const { reason, delivery, references } = await cancel();
    await expectCollected(references);
    expect(reason).toMatchObject(
      mode === 'reselection' ? { code: 'SELECTION_SUPERSEDED' } : { name: 'AbortError' },
    );
    expect(delivery.reason).toMatchObject({ name: 'AbortError' });
    expect(delivery.reason).not.toBe(reason);
  },
);

it('keeps a Catalog usable without retaining the active delivery ports', async () => {
  function catalogOnly() {
    const host = createHost();
    const load = () => {};
    const platform = createPlatform({ id: 'catalog', apiVersion: '1.0.0', host, load });
    return {
      catalog: platform.catalog,
      references: {
        host: new WeakRef(host),
        load: new WeakRef(load),
        platform: new WeakRef(platform),
      },
    };
  }
  const { catalog, references } = catalogOnly();
  await expectCollected(references);
  const artifact = catalog.add({
    manifest: { name: 'tool', version: '1.0.0' },
    revision: '1',
    reference: 'tool',
  });
  expect(catalog.list()).toEqual([artifact]);
});

it.each(['success', 'failure'])(
  'a retained Catalog releases delivery ports after withdrawal %s',
  async (outcome) => {
    async function dispose() {
      const host = createHost();
      const load = () => {};
      const failure =
        outcome === 'failure' ? new Error('Withdrawal failed', { cause: host }) : undefined;
      const platform = createPlatform({
        id: 'catalog',
        apiVersion: '1.0.0',
        load,
        host: hostWithSubscription(host, (listener) => {
          const subscription = host.diagnostics.subscribe(listener);
          return {
            [Symbol.dispose]() {
              subscription[Symbol.dispose]();
              if (failure) throw failure;
            },
          };
        }),
      });
      const { catalog } = platform;
      const reference = { module: 'released' };
      add(platform, 'sample', reference);
      expect(catalog.list()[0]?.reference).toBe(reference);
      const closing = platform[Symbol.asyncDispose]();
      const result = await closing.then(
        () => 'success',
        (reason: unknown) => reason,
      );
      expect(result).toBe(failure ?? 'success');
      expect(platform[Symbol.asyncDispose]()).toBe(closing);
      return {
        catalog,
        references: {
          reference: new WeakRef(reference),
          platform: new WeakRef(platform),
          host: new WeakRef(host),
          load: new WeakRef(load),
        },
      };
    }
    const { catalog, references } = await dispose();
    await expectCollected(references);
    expect(catalog.list()).toEqual([]);
  },
);

it('releases loading, admission and error reporting callbacks while application code retains the disposed Platform', async () => {
  async function dispose() {
    const load = () => definePlugin({ name: 'sample', setup() {} });
    const authorize = () => {};
    const onError = () => {};
    const host = createHost({ onError });
    const platform = createPlatform({
      id: 'retained',
      host,
      apiVersion: '1.0.0',
      load,
      authorize,
    });
    await platform.activate([await select(platform, 'sample', 'one')]);
    await platform[Symbol.asyncDispose]();
    return {
      platform,
      references: {
        host: new WeakRef(host),
        load: new WeakRef(load),
        authorize: new WeakRef(authorize),
        onError: new WeakRef(onError),
      },
    };
  }
  const { platform, references } = await dispose();
  await expectCollected(references);
  expect(platform.status).toBe('disposed');
});

it('does not pin withdrawn artifact references or loaded plugins for a live Platform', async () => {
  await using platform = createPlatform({
    id: 'cache-lifetime',
    host: createHost(),
    apiVersion: '1.0.0',
    load: (reference: { plugin: AnyPlugin }) => reference.plugin,
  });
  async function retired() {
    const plugin = emptyPlugin('retired');
    const reference = { plugin };
    const artifact = add(platform, 'retired', reference);
    const [registration] = await platform.select([artifact]);
    await platform.activate([registration]);
    await platform.activate([], { remove: [registration] });
    platform.catalog.remove(artifact);
    return {
      reference: new WeakRef(reference),
      plugin: new WeakRef(plugin),
      artifact: new WeakRef(artifact),
    };
  }
  await expectCollected(await retired());
  expect(platform.status).toBe('active');
});

it("releases a removed selection's plugin even when its Artifact stays reachable", async () => {
  let loaded: WeakRef<AnyPlugin>;
  await using platform = createPlatform({
    id: 'selected-code',
    host: createHost(),
    apiVersion: '1.0.0',
    load() {
      const plugin = emptyPlugin('sample');
      loaded = new WeakRef(plugin);
      return plugin;
    },
  });
  const artifact = add(platform, 'sample', 'one');
  const [registration] = await platform.select([artifact]);
  await platform.activate([registration]);
  await platform.activate([], { remove: [registration] });
  platform.catalog.remove(artifact);
  await expectCollected({ plugin: loaded! });
  expect(artifact.reference).toBe('one');
  expect(platform.status).toBe('active');
});

it('detaches an aborted caller while a different caller still waits on a shared module', async () => {
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const platform = createPlatform({
    id: 'waiter-lifetime',
    host: createHost(),
    apiVersion: '1.0.0',
    async load() {
      entered.resolve();
      await resume.promise;
      return emptyPlugin('sample');
    },
  });
  const registration = await select(platform, 'sample', 'one');
  const pending = platform.activate([registration]);
  await entered.promise;
  async function cancelled() {
    const controller = createCancellation();
    const reason = { request: 'aborted' };
    const attempt = platform
      .activate([registration], { signal: controller.signal })
      .catch((error: unknown) => error);
    await setImmediate();
    controller.abort(reason);
    expect(await attempt).toBe(reason);
    return new WeakRef(reason);
  }
  try {
    await expectCollected({ reason: await cancelled() });
  } finally {
    resume.resolve();
    await pending;
    await platform[Symbol.asyncDispose]();
  }
});
