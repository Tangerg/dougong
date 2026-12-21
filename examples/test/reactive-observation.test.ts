import { setImmediate } from 'node:timers/promises';
import { describe, expect, it, vi } from 'vitest';
import { expectCollected } from '../../shared/test-support/garbage';
import { ControlledReadable } from '../../shared/test-support/controlled-readable';
import {
  createHost,
  definePlugin,
  DougongError,
  type ChildLifetime,
  type Host,
  type HostLogRecord,
} from 'dougong';
import { observe, bridge, signal, type Observer, type Readable } from '@dougongjs/reactive';
import { installPlugin, stagePlugin } from '../../shared/test-support/plugins';
import { errorTree } from '../../shared/test-support/error-tree';

function disposable(dispose: () => void): Disposable {
  return { [Symbol.dispose]: dispose };
}

function observeHostErrors(expected = 1) {
  const failures: unknown[] = [];
  const reported = Promise.withResolvers<void>();
  return {
    failures,
    reported: reported.promise,
    log: (record: HostLogRecord) => {
      if (record.level !== 'error') return;
      failures.push(record.message);
      if (failures.length === expected) reported.resolve();
    },
  };
}

function isQuarantineFailure(error: unknown): error is DougongError<'HOST_QUARANTINED'> {
  return error instanceof DougongError && error.code === 'HOST_QUARANTINED';
}

function installObservation(
  host: Host,
  source: Readable<number>,
  callback: Observer<number, ChildLifetime>,
) {
  return installPlugin(host, {
    name: 'observer',
    setup({ lifetime }) {
      observe(lifetime, source, callback);
    },
  });
}

describe('observe composition', () => {
  it('does not establish a replacement after cancellation during the previous cleanup', async () => {
    const entered = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const cancelled = Promise.withResolvers<void>();
    const report = vi.fn<(error: unknown) => void>();
    const host = createHost({ onError: report });
    const change = host.change();
    const [source, setSource] = signal(1);
    const seen: number[] = [];
    stagePlugin(change, {
      name: 'observe.cancelled-replacement',
      setup(context) {
        context.lifetime.signal.onAbort(() => cancelled.resolve());
        observe(context.lifetime, source, (value, child) => {
          seen.push(value);
          child.defer(async () => {
            entered.resolve();
            await resume.promise;
          });
        });
      },
    });
    await host.apply(await host.plan(change));
    await host.start();
    setSource(2);
    await entered.promise;
    const stopped = host.stop();
    await cancelled.promise;
    resume.resolve();
    await stopped;
    expect(seen).toEqual([1]);
    expect(report).not.toHaveBeenCalled();
  });

  it('reads the initial value after ownership and subscription have been established', async () => {
    const host = createHost();
    const change = host.change();
    const [source, setSource] = signal(0);
    const seen: number[] = [];
    let begin!: () => AsyncDisposable;
    const installation = change.install('observe.initial-boundary', {
      plugin: definePlugin({
        name: 'observe.initial-boundary',
        setup(context) {
          begin = () => observe(context.lifetime, source, (value) => seen.push(value));
        },
      }),
    });
    await host.apply(await host.plan(change));
    await host.start();
    const subscription = host.diagnostics.subscribe(() => {
      const lifetime = host.diagnostics
        .get()
        .installations.find((item) => item.id === installation.id)?.lifetime;
      if (lifetime?.children.length) setSource(1);
    });
    try {
      const observation = begin();
      await setImmediate();
      expect(seen).toEqual([1]);
      await observation[Symbol.asyncDispose]();
    } finally {
      subscription[Symbol.dispose]();
      await host.stop();
    }
  });

  it('rejects callable thenables and releases the initial subscription', async () => {
    const source = new ControlledReadable(1);
    const thenable = new Proxy(() => undefined, {
      has(target, property) {
        return property === 'then' || Reflect.has(target, property);
      },
      get(target, property, receiver) {
        if (property === 'then') {
          return (_resolve: (value: void) => void, reject: (error: unknown) => void) => {
            reject(new Error('thenable rejected'));
          };
        }
        return Reflect.get(target, property, receiver);
      },
    });
    const host = createHost();
    await installObservation(host, source, (() => thenable) as () => void);
    const failure = await host.start().catch((error: unknown) => error);
    expect(errorTree(failure)).toContainEqual(
      new TypeError('Observers must be synchronous; use owner.spawn() for async work'),
    );
    expect(source.subscriptionsDisposed).toBe(1);
  });

  it('leaves initial cleanup failure visible to owner rollback', async () => {
    const source = new ControlledReadable(1);
    const observerFailure = new Error('observer failed');
    const cleanupFailure = new Error('observation cleanup failed');
    const report = vi.fn<(error: unknown) => void>();
    const host = createHost({ onError: report });
    await installObservation(host, source, (_value, lifetime) => {
      lifetime.defer(() => {
        throw cleanupFailure;
      });
      throw observerFailure;
    });
    const failure = await host.start().catch((error: unknown) => error);

    expect(errorTree(failure)).toEqual(expect.arrayContaining([observerFailure, cleanupFailure]));
    expect(report).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        code: 'HOST_QUARANTINED',
        details: expect.objectContaining({ phase: 'release' }),
      }),
    );
  });

  it('fails initial subscription without running the observer', async () => {
    const source = new ControlledReadable(1);
    source.subscribeError = new Error('subscribe failed');
    const callback = vi.fn<() => void>();
    const host = createHost();
    await installObservation(host, source, callback);
    const failure = await host.start().catch((error: unknown) => error);
    expect(errorTree(failure)).toContain(source.subscribeError);
    expect(callback).not.toHaveBeenCalled();
  });

  it.each(['read', 'observer'] as const)(
    'releases the subscription and partial resources after a %s failure',
    async (stage) => {
      const source = new ControlledReadable(1);
      const trace: string[] = [];
      const logger = observeHostErrors();
      const failure = new Error(`${stage} failed`);
      await using host = createHost({ log: logger.log });
      await installObservation(host, source, (value, lifetime) => {
        trace.push(`start:${value}`);
        lifetime.defer(() => trace.push(`stop:${value}`));
        if (value === 2 && stage === 'observer') throw failure;
      });
      await host.start();

      source.value = 2;
      if (stage === 'read') source.getError = failure;
      source.notify();
      const expected =
        stage === 'read' ? ['start:1', 'stop:1'] : ['start:1', 'stop:1', 'start:2', 'stop:2'];
      await logger.reported;
      expect(trace).toEqual(expected);
      expect(source.subscriptionsDisposed).toBe(1);
      expect(logger.failures).toEqual([failure]);
      source.value = 3;
      source.notify();
      await setImmediate();
      expect(trace).toEqual(expected);
    },
  );

  it('releases source, observer and value after an observation stops', async () => {
    const fixture = await createStoppedObservationRetentionFixture();
    try {
      await expectCollected(fixture.references);
    } finally {
      await fixture.host.stop();
    }
  });

  it.each([1, 2])(
    'keeps cleanup failure in the Host quarantine and observation task at value %i',
    async (failedValue) => {
      const source = new ControlledReadable(1);
      const trace: string[] = [];
      const logger = observeHostErrors(2);
      const observerFailure = new Error('observer failed');
      const cleanupFailure = new Error('resource release failed');
      const host = createHost({ log: logger.log });
      await installObservation(host, source, (value, lifetime) => {
        trace.push(`start:${value}`);
        lifetime.defer(() => {
          trace.push(`stop:${value}`);
          if (value === failedValue) throw cleanupFailure;
        });
        if (value === 2) throw observerFailure;
      });
      await host.start();
      source.value = 2;
      source.notify();
      const expected =
        failedValue === 1 ? ['start:1', 'stop:1'] : ['start:1', 'stop:1', 'start:2', 'stop:2'];
      await logger.reported;
      expect(source.subscriptionsDisposed).toBe(1);
      expect(logger.failures).toHaveLength(2);
      source.value = 3;
      source.notify();
      await setImmediate();
      expect(trace).toEqual(expected);
      const { failures } = logger;
      const quarantines = failures.filter(isQuarantineFailure);
      const taskFailures = failures.filter((failure) => !isQuarantineFailure(failure));
      expect(quarantines).toHaveLength(1);
      expect(taskFailures).toHaveLength(1);
      expect(errorTree(quarantines[0])).toContain(cleanupFailure);
      expect(errorTree(taskFailures[0])).toEqual(
        expect.arrayContaining(
          failedValue === 1 ? [cleanupFailure] : [observerFailure, cleanupFailure],
        ),
      );
      expect(host.status).toBe('quarantined');
      const revision = host.stateRevision;
      await expect(host.stop()).rejects.toMatchObject({
        code: 'HOST_QUARANTINED',
        details: { outcome: 'quarantined' },
      });
      expect(host.status).toBe('quarantined');
      expect(host.stateRevision).toBe(revision);
      expect(trace).toEqual(expected);
      expect(failures).toHaveLength(2);
    },
  );
});

async function createStoppedObservationRetentionFixture() {
  let value: object | undefined = {};
  let source: ControlledReadable<object | undefined> | undefined = new ControlledReadable(value);
  let observer: ((value: object | undefined) => void) | undefined = () => undefined;
  const references = {
    source: new WeakRef(source),
    observer: new WeakRef(observer),
    value: new WeakRef(value),
  };
  const declaration: {
    source: ControlledReadable<object | undefined> | undefined;
    observer: ((value: object | undefined) => void) | undefined;
  } = { source, observer };
  const logger = observeHostErrors();
  const host = createHost({ log: logger.log });
  await installPlugin(host, {
    name: 'observe.stopped-retention',
    setup(context) {
      const currentSource = declaration.source;
      const currentObserver = declaration.observer;
      if (!currentSource || !currentObserver) throw new Error('Observation fixture was released');
      observe(context.lifetime, currentSource, currentObserver);
    },
  });
  await host.start();

  source.getError = new Error('stop observation');
  source.notify();
  await logger.reported;
  expect(source.subscriptionsDisposed).toBe(1);

  source.value = undefined;
  declaration.source = undefined;
  declaration.observer = undefined;
  source = undefined;
  observer = undefined;
  value = undefined;
  return { host, references };
}

it('observes only the latest value after asynchronous cleanup completes', async () => {
  const source = new ControlledReadable('A');
  const cleaning = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const delivered = Promise.withResolvers<void>();
  const seen: string[] = [];
  await using host = createHost();
  await installPlugin(host, {
    name: 'observe.latest',
    setup(context) {
      observe(context.lifetime, source, (value, child) => {
        seen.push(value);
        if (value === 'C') delivered.resolve();
        child.defer(async () => {
          if (value === 'A') {
            cleaning.resolve();
            await release.promise;
          }
        });
      });
    },
  });
  await host.start();
  source.value = 'B';
  source.notify();
  await cleaning.promise;
  source.value = 'C';
  source.notify();
  release.resolve();
  await delivered.promise;
  expect(seen).toEqual(['A', 'C']);
});

it('keeps failed unsubscription owned after a source read stops the drain', async () => {
  let notify!: () => void;
  let broken = false;
  const releaseError = new Error('subscription still active');
  const release = vi.fn<() => never>(() => {
    throw releaseError;
  });
  const reported = Promise.withResolvers<unknown>();
  const quarantined = Promise.withResolvers<DougongError<'HOST_QUARANTINED'>>();
  const source: Readable<number> = {
    get() {
      if (broken) throw new Error('read failed');
      return 1;
    },
    subscribe(listener) {
      notify = listener;
      return disposable(release);
    },
  };
  const host = createHost({
    onError(error) {
      reported.resolve(error);
      if (isQuarantineFailure(error)) quarantined.resolve(error);
    },
  });
  await installPlugin(host, {
    name: 'observer',
    setup({ lifetime }) {
      observe(lifetime, source, () => undefined);
    },
  });
  await host.start();
  broken = true;
  notify();
  expect(errorTree(await reported.promise)).toContain(releaseError);
  expect(errorTree(await quarantined.promise)).toContain(releaseError);
  expect(host.status).toBe('quarantined');
  const revision = host.stateRevision;
  const retained = host.diagnostics.get().unresolved;
  expect(retained.map((entry) => entry.installation)).toEqual(['observer']);
  expect(retained[0]?.lifetime.unresolved).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: 'cleanup',
        error: expect.objectContaining({ message: releaseError.message }),
      }),
    ]),
  );
  const failure = await host.stop().catch((error: unknown) => error);
  expect(failure).toMatchObject({ code: 'HOST_QUARANTINED' });
  expect(host.stateRevision).toBe(revision);
  expect(release).toHaveBeenCalledOnce();
});

it.each(['bridge', 'observe'] as const)(
  'releases the owner registration after clean %s construction failure',
  async (adapter) => {
    let attach!: () => void;
    const failed = new Error('post-attachment read failed');
    let subscribed = false;
    const source: Readable<number> = {
      get() {
        if (subscribed) throw failed;
        return 0;
      },
      subscribe() {
        subscribed = true;
        return disposable(() => {
          subscribed = false;
        });
      },
    };
    await using host = createHost();
    await installPlugin(host, {
      name: 'owner',
      setup({ lifetime }) {
        attach = () => {
          if (adapter === 'bridge') bridge(lifetime, source);
          else observe(lifetime, source, () => undefined);
        };
      },
    });
    await host.start();
    const before = host.diagnostics.get().installations[0]!.lifetime!;
    const restored = Promise.withResolvers<void>();
    using _subscription = host.diagnostics.subscribe(() => {
      const current = host.diagnostics.get().installations[0]!.lifetime!;
      if (
        current.cleanups === before.cleanups
        && current.children.length === before.children.length
      )
        restored.resolve();
    });
    expect(attach).toThrow(failed);
    await restored.promise;
    expect(subscribed).toBe(false);
    expect(host.diagnostics.get().installations[0]?.lifetime).toEqual(before);
  },
);
