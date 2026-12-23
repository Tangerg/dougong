import { afterMilliseconds } from '../../../shared/test-support/deadline';
import { whenQuarantineRetains } from '../../../shared/test-support/quarantine';
import { setImmediate } from 'node:timers/promises';
import { afterEach, expect, it, vi } from 'vitest';
import { errorTree } from '../../../shared/test-support/error-tree';
import { installPlugin, stagePlugin } from '../../../shared/test-support/plugins';
import {
  createCancellation,
  createHost,
  definePlugin,
  type CancellationSignal,
  type HostOptions,
  type HostSnapshot,
  type InstanceSnapshot,
  type LifetimeContext,
} from '../src/index';
import { service } from 'dougong/contracts';

afterEach(() => vi.useRealTimers());

it.each(['cleanup', 'deadline registration', 'alarm disposal'] as const)(
  'closes ingress before reading a failed child %s and records it once',
  async (stage) => {
    const value = service<number>('owner/value');
    const borrowed = vi.fn<(value: number) => number>((n) => n);
    const reported = Promise.withResolvers<unknown>();
    const reads: string[] = [];
    let scheduled = false;
    let release!: AsyncDisposable;
    const failure = Object.defineProperties(new Error(), {
      stack: { value: 'application stack' },
      message: {
        get() {
          reads.push(host.diagnostics.get().status);
          try {
            host.useSync(value, borrowed);
          } catch (error) {
            reads.push((error as { code: string }).code);
          }
          return 'release failed at ' + reads.length;
        },
      },
    });
    const host = createHost({
      onError: reported.resolve,
      shutdownDeadline() {
        if (scheduled) return { [Symbol.dispose]() {} };
        scheduled = true;
        if (stage === 'deadline registration') throw failure;
        return {
          [Symbol.dispose]() {
            if (stage === 'alarm disposal') throw failure;
          },
        };
      },
    });
    await installPlugin(host, {
      name: 'owner',
      provides: { value },
      setup({ lifetime }) {
        const child = lifetime.child('nested');
        release =
          stage === 'cleanup'
            ? child.defer(() => {
                throw failure;
              })
            : child;
        return { value: 42 };
      },
    });
    await host.start();
    let first: HostSnapshot | undefined;
    let retained: InstanceSnapshot | undefined;
    using _subscription = host.diagnostics.subscribe(() => {
      if (host.status !== 'quarantined') return;
      first ??= host.diagnostics.get();
      retained ??= host.instances.get()[0];
    });
    const direct = await Promise.resolve(release[Symbol.asyncDispose]()).catch(
      (error: unknown) => error,
    );
    const result = await reported.promise;
    expect(borrowed).not.toHaveBeenCalled();
    expect(reads).toEqual(['quarantined', 'HOST_QUARANTINED']);
    expect(first?.error?.errors?.[0]?.message).toBe('release failed at 2');
    expect(retained?.lifetime.children[0]?.unresolved[0]?.error.message).toBe(
      'release failed at 2',
    );
    expect(errorTree(result)).toContain(failure);
    expect(errorTree(direct)).toContain(failure);
  },
);

it.each(['setup', 'cleanup'] as const)(
  'makes quarantine visible to the accessors of a failed %s before delivering its record',
  async (stage) => {
    const host = createHost();
    const reads: HostSnapshot[] = [];
    const failure = Object.defineProperty(new Error(), 'message', {
      get() {
        if (host.status === 'quarantined') reads.push(host.diagnostics.get());
        return stage + ' failed';
      },
    });
    await installPlugin(host, {
      name: 'owner',
      setup({ lifetime }) {
        lifetime.defer(() => {
          throw stage === 'cleanup' ? failure : new Error('cleanup failed');
        });
        if (stage === 'setup') throw failure;
      },
    });
    const delivered: HostSnapshot[] = [];
    using _subscription = host.diagnostics.subscribe(() => {
      const snapshot = host.diagnostics.get();
      if (snapshot.status === 'quarantined') delivered.push(snapshot);
    });

    const failing = stage === 'setup' ? host.start() : host.start().then(() => host.stop());
    await expect(failing).rejects.toMatchObject({ code: 'HOST_QUARANTINED' });
    expect(reads.length).toBeGreaterThan(0);
    for (const snapshot of reads) {
      expect(snapshot.stateRevision).toBe(host.stateRevision);
      expect(snapshot.status).toBe('quarantined');
      expect(snapshot.installations[0]?.status).toBe('quarantined');
    }
    expect(delivered[0]?.error?.errors?.map(({ message }) => message)).toEqual(
      stage === 'setup' ? ['setup failed', 'cleanup failed'] : ['cleanup failed'],
    );
  },
);

it('records what quarantined the Host before any plugin hears of it', async () => {
  const entered = Promise.withResolvers<void>();
  const { host, initial, releaseFailure, releaseEarly } = quarantineFixture();
  const heard: unknown[] = [];
  const listen = ({ signal }: LifetimeContext) =>
    signal.onAbort(() => heard.push(host.diagnostics.get().error?.errors?.map((e) => e.message)));
  stagePlugin(initial, {
    name: 'prepared',
    setup({ lifetime }) {
      listen(lifetime);
    },
  });
  stagePlugin(initial, {
    name: 'preparing',
    setup({ lifetime }) {
      entered.resolve();
      return new Promise<void>((resolve) => {
        listen(lifetime);
        lifetime.signal.onAbort(() => resolve());
      });
    },
  });
  await host.apply(await host.plan(initial));
  const starting = host.start().catch((error: unknown) => error);
  await entered.promise;
  await expect(releaseEarly()).rejects.toBe(releaseFailure);
  expect(await starting).toMatchObject({ code: 'HOST_QUARANTINED' });
  expect(heard).toEqual([[releaseFailure.message], [releaseFailure.message]]);
});

it('records each failed release once after blocking even unaffected services during removal', async () => {
  const host = createHost();
  const value = service<number>('retained/value');
  const borrowed = vi.fn<(n: number) => number>((n) => n);
  const reads: string[] = [];
  const failure = Object.defineProperties(new Error(), {
    stack: { value: 'application stack' },
    message: {
      get() {
        reads.push(host.status);
        try {
          host.useSync(value, borrowed);
        } catch (error) {
          return (error as { code: string }).code + ' ' + reads.length;
        }
        return 'borrow succeeded';
      },
    },
  });
  const initial = host.change();
  stagePlugin(initial, {
    name: 'retained',
    provides: { value },
    setup: () => ({ value: 42 }),
  });
  stagePlugin(initial, {
    name: 'retiring',
    setup({ lifetime }) {
      const child = lifetime.child('nested');
      const release = () => {
        throw failure;
      };
      child.defer(release);
      child.defer(release);
    },
  });
  await host.apply(await host.plan(initial));
  await host.start();
  const change = host.change();
  change.remove(host.installation('retiring')!);
  const result = await host.apply(await host.plan(change)).catch((error: unknown) => error);
  expect(borrowed).not.toHaveBeenCalled();
  expect(reads).toEqual(['quarantined', 'quarantined']);
  expect(result).toMatchObject({ cause: { errors: [failure, failure] } });
  const messages = host.diagnostics.get().error?.errors?.map(({ message }) => message);
  const obligations = host.instances.get()[0]?.lifetime.children[0]?.unresolved;
  expect(messages).toEqual(['HOST_QUARANTINED 1', 'HOST_QUARANTINED 2']);
  expect(obligations?.map(({ error }) => error.message).toReversed()).toEqual(messages);
});

it('keeps quarantine terminal after its last pending release finishes', async () => {
  vi.useFakeTimers();
  const release = Promise.withResolvers<void>();
  const cleanup = vi.fn<() => Promise<void>>(() => release.promise);
  const value = service<number>('terminal/value');
  const setup = vi.fn<() => void>();
  const host = createHost({ shutdownDeadline: afterMilliseconds(10) });
  await installPlugin(host, {
    name: 'owner',
    provides: { value },
    setup({ lifetime }) {
      setup();
      lifetime.defer(cleanup);
      return { value: 1 };
    },
  });

  try {
    await host.start();
    const draft = host.change();
    const plan = await host.plan(host.change());
    const stopping = host.stop().catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(10);
    expect(await stopping).toMatchObject({
      code: 'HOST_QUARANTINED',
      details: { outcome: 'quarantined', phase: 'stop' },
    });
    const committed = host.diagnostics.get();
    expect(host.instances.get()).toHaveLength(1);
    const drained = whenQuarantineRetains(host, []);
    release.resolve();
    await drained;

    expect(host.instances.get()).toEqual([]);
    expect(host.installation('owner')?.status).toBe('quarantined');
    expect(() => host.change()).toThrowError(expect.objectContaining({ code: 'HOST_QUARANTINED' }));
    for (const command of [
      () => host.plan(draft),
      () => host.apply(plan),
      () => host.start(),
      () => host.stop(),
      () => host[Symbol.asyncDispose](),
      () =>
        host.use(value, () => {
          throw new Error('borrow must not run');
        }),
    ]) {
      await expect(command()).rejects.toMatchObject({ code: 'HOST_QUARANTINED' });
    }
    expect(host.diagnostics.get()).toBe(committed);
    expect(cleanup).toHaveBeenCalledOnce();
    expect(setup).toHaveBeenCalledOnce();
  } finally {
    release.resolve();
    vi.useRealTimers();
  }
});

it('distinguishes terminal restoration failure from unresolved resource ownership', async () => {
  const released: string[] = [];
  const value = service<number>('restoration/independent');
  const restoringCleanup = Promise.withResolvers<void>();
  const finishRestoring = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  let starts = 0;
  const previous = definePlugin({
    name: 'previous',
    setup({ lifetime }) {
      const generation = ++starts;
      lifetime.defer(async () => {
        if (generation > 1) {
          restoringCleanup.resolve();
          await finishRestoring.promise;
        }
        released.push(`previous:${generation}`);
      });
      if (generation > 1) throw new Error('restoration failed');
    },
  });
  const host = createHost();
  const initial = host.change();
  initial.install('target', { plugin: previous });
  stagePlugin(initial, {
    name: 'independent',
    provides: { value },
    setup({ lifetime }) {
      lifetime.defer(async () => {
        entered.resolve();
        await resume.promise;
        released.push('independent');
      });
      return { value: 1 };
    },
  });
  await host.apply(await host.plan(initial));
  await host.start();
  const change = host.change();
  change.replace(host.installation('target')!, {
    plugin: definePlugin({
      name: 'replacement',
      setup({ lifetime }) {
        lifetime.defer(() => {
          released.push('replacement');
        });
        throw new Error('replacement failed');
      },
    }),
  });

  const pending = await host.plan(host.change());
  const changing = host.apply(await host.plan(change)).catch((error: unknown) => error);
  await restoringCleanup.promise;
  const whileRestoring = host.diagnostics.get();
  const cancelled = pending.revisionSignal.reason;
  const borrow = await host.use(value, (current) => current).catch((error: unknown) => error);
  finishRestoring.resolve();
  await entered.promise;
  try {
    expect(borrow).toMatchObject({ code: 'HOST_QUARANTINED' });
    expect(cancelled).toMatchObject({ code: 'HOST_QUARANTINED' });
    expect(whileRestoring.status).toBe('quarantined');
    expect(whileRestoring.error?.errors?.map(({ message }) => message)).toEqual([
      'replacement failed',
      'restoration failed',
    ]);
    expect(host.diagnostics.get().status).toBe('quarantined');
    expect(host.installation('target')?.status).toBe('quarantined');
    expect(host.diagnostics.get().installations.map((entry) => entry.status)).toEqual([
      'quarantined',
      'quarantined',
    ]);
  } finally {
    resume.resolve();
  }
  expect(await changing).toMatchObject({
    code: 'HOST_QUARANTINED',
    details: { outcome: 'quarantined', phase: 'restore' },
  });
  expect(released).toEqual(['previous:1', 'replacement', 'previous:2', 'independent']);
  expect(host.instances.get()).toEqual([]);
  expect(host.diagnostics.get().error?.message).not.toContain('unresolved release obligations');
  await expect(host.start()).rejects.toMatchObject({ code: 'HOST_QUARANTINED' });
  expect(starts).toBe(2);
});

const shutdownTimeoutMilliseconds = 10;

it('reports quarantine before a foreground borrow drains and then releases its independent owner once', async () => {
  const value = service<number>('quarantine-progress/borrowed');
  const resume = Promise.withResolvers<void>();
  const reported = Promise.withResolvers<unknown>();
  const failure = new Error('early release failed');
  const releaseFailed = vi.fn<() => never>(() => {
    throw failure;
  });
  const releaseBorrowed = vi.fn<() => void>();
  const report = vi.fn<(error: unknown) => void>((error) => reported.resolve(error));
  let early!: AsyncDisposable;
  let borrowedSignal!: CancellationSignal;
  const host = createHost({ onError: report });
  const initial = host.change();
  stagePlugin(initial, {
    name: 'borrowed',
    provides: { value },
    setup({ lifetime }) {
      borrowedSignal = lifetime.signal;
      lifetime.defer(releaseBorrowed);
      return { value: 1 };
    },
  });
  stagePlugin(initial, {
    name: 'failed',
    setup({ lifetime }) {
      early = lifetime.defer(releaseFailed);
    },
  });
  await host.apply(await host.plan(initial));
  await host.start();
  const revision = host.stateRevision;
  const borrowing = host.use(value, async () => {
    await resume.promise;
    expect(releaseBorrowed).not.toHaveBeenCalled();
  });
  try {
    await expect(early[Symbol.asyncDispose]()).rejects.toBe(failure);
    const quarantine = await reported.promise;
    expect(quarantine).toMatchObject({ code: 'HOST_QUARANTINED' });
    expect(errorTree(quarantine).filter((cause) => cause === failure)).toHaveLength(1);
    expect(borrowedSignal.aborted).toBe(true);
    expect(releaseBorrowed).not.toHaveBeenCalled();
    expect(
      host.instances.get().find(({ installation }) => installation === 'borrowed')?.lifetime,
    ).toMatchObject({ phase: 'disposing', foreground: 1 });
    await expect(host.use(value, () => undefined)).rejects.toMatchObject({
      code: 'HOST_QUARANTINED',
    });

    const failed = host.instances.get()[1];
    const drained = whenQuarantineRetains(host, ['failed']);
    resume.resolve();
    await borrowing;
    await drained;
    expect(host.instances.get()[0]).toBe(failed);
    expect(releaseBorrowed).toHaveBeenCalledOnce();
    expect(releaseFailed).toHaveBeenCalledOnce();
    expect(report).toHaveBeenCalledOnce();
    expect(host.instances.get()).toHaveLength(1);
    expect(host.stateRevision).toBe(revision + 1);
    await expect(host.stop()).rejects.toMatchObject({ code: 'HOST_QUARANTINED' });
    expect(releaseFailed).toHaveBeenCalledOnce();
  } finally {
    resume.resolve();
    await borrowing;
  }
});

it('cancels cooperative foreground work and joins its cancellation before destroying its resources', async () => {
  const operation = service<() => Promise<void>>('quarantine-progress/cancellable');
  const reported = Promise.withResolvers<unknown>();
  const cancelled = Promise.withResolvers<void>();
  const report = vi.fn<(error: unknown) => void>((error) => reported.resolve(error));
  let early!: AsyncDisposable;
  let signal!: CancellationSignal;
  let subscription: Disposable | undefined;
  let exited = false;
  const release = vi.fn<() => void>(() => {
    expect(exited).toBe(true);
  });
  const cancel = vi.fn<() => void>(() => cancelled.reject(signal.reason));
  const host = createHost({ onError: report });
  const initial = host.change();
  stagePlugin(initial, {
    name: 'failed',
    setup({ lifetime }) {
      early = lifetime.defer(() => {
        throw new Error('early release failed');
      });
    },
  });
  stagePlugin(initial, {
    name: 'cancellable',
    provides: { operation },
    setup({ lifetime }) {
      signal = lifetime.signal;
      lifetime.defer(release);
      return {
        async operation() {
          subscription = signal.onAbort(cancel);
          try {
            await cancelled.promise;
          } finally {
            exited = true;
          }
        },
      };
    },
  });
  await host.apply(await host.plan(initial));
  await host.start();
  const borrowing = host.use(operation, (run) => run()).catch((error: unknown) => error);
  const drained = whenQuarantineRetains(host, ['failed']);
  try {
    await expect(early[Symbol.asyncDispose]()).rejects.toThrow('early release failed');
    await reported.promise;
    expect(signal.aborted).toBe(true);
    expect(await borrowing).toBe(signal.reason);
    await drained;
    expect(cancel).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
    expect(report).toHaveBeenCalledOnce();
    expect(host.instances.get().map(({ installation }) => installation)).toEqual(['failed']);
  } finally {
    subscription?.[Symbol.dispose]();
    cancelled.resolve();
    await borrowing;
  }
});

it('releases independent work at the deadline and keeps transitive providers until a timed-out consumer exits', async () => {
  vi.useFakeTimers();
  const root = service<() => void>('quarantine-progress/root');
  const provider = service<() => void>('quarantine-progress/provider');
  const resume = Promise.withResolvers<void>();
  const released: string[] = [];
  const report = vi.fn<(error: unknown) => void>();
  const releaseConsumer = vi.fn<() => Promise<void>>();
  let rootSignal!: CancellationSignal;
  let providerSignal!: CancellationSignal;
  const host = createHost({
    shutdownDeadline: afterMilliseconds(shutdownTimeoutMilliseconds),
    onError: report,
  });
  const initial = host.change();
  stagePlugin(initial, {
    name: 'root',
    provides: { root },
    setup({ lifetime }) {
      rootSignal = lifetime.signal;
      lifetime.defer(() => {
        released.push('root');
      });
      return { root: () => expect(rootSignal.aborted).toBe(false) };
    },
  });
  stagePlugin(initial, {
    name: 'provider',
    provides: { provider },
    requires: { root },
    setup({ lifetime, dependencies }) {
      providerSignal = lifetime.signal;
      lifetime.defer(() => {
        dependencies.root();
        released.push('provider');
      });
      return {
        provider() {
          expect(providerSignal.aborted).toBe(false);
          dependencies.root();
        },
      };
    },
  });
  stagePlugin(initial, {
    name: 'independent',
    setup({ lifetime }) {
      lifetime.defer(() => {
        released.push('independent');
      });
    },
  });
  stagePlugin(initial, {
    name: 'consumer',
    requires: { provider },
    setup({ lifetime, dependencies }) {
      releaseConsumer.mockImplementation(async () => {
        dependencies.provider();
        await resume.promise;
        dependencies.provider();
        released.push('consumer');
      });
      lifetime.defer(releaseConsumer);
    },
  });
  await host.apply(await host.plan(initial));
  await host.start();
  const stopping = host.stop().catch((error: unknown) => error);
  try {
    await vi.advanceTimersByTimeAsync(shutdownTimeoutMilliseconds);
    expect(await stopping).toMatchObject({ code: 'HOST_QUARANTINED' });
    const revision = host.stateRevision;
    expect(released).toEqual(['independent']);
    expect(rootSignal.aborted).toBe(false);
    expect(providerSignal.aborted).toBe(false);
    const snapshots: ReadonlyArray<InstanceSnapshot>[] = [];
    using _subscription = host.instances.subscribe(() => {
      snapshots.push(host.instances.get());
    });

    resume.resolve();
    await vi.runAllTimersAsync();
    expect(released).toEqual(['independent', 'consumer', 'provider', 'root']);
    expect(releaseConsumer).toHaveBeenCalledOnce();
    expect(report).not.toHaveBeenCalled();
    expect(rootSignal.aborted).toBe(true);
    expect(providerSignal.aborted).toBe(true);
    expect(host.stateRevision).toBe(revision);
    expect(host.instances.get()).toEqual([]);
    expect(snapshots.at(-1)).toBe(host.instances.get());
    expect(() => host.instances.subscribe(() => undefined)).toThrow('disposed');
    await expect(host.start()).rejects.toMatchObject({ code: 'HOST_QUARANTINED' });
    expect(released).toEqual(['independent', 'consumer', 'provider', 'root']);
  } finally {
    resume.resolve();
    await vi.runAllTimersAsync();
    await stopping;
  }
});

it.each(['consumer', 'provider'] as const)(
  'reports a late %s cleanup failure once and retains the providers it still owns',
  async (failing) => {
    vi.useFakeTimers();
    const root = service<number>('quarantine-progress/failure-root');
    const provider = service<number>('quarantine-progress/failure-provider');
    const resume = Promise.withResolvers<void>();
    const failure = new Error(failing + ' failed after the deadline');
    const releaseRoot = vi.fn<() => void>();
    const releaseProvider = vi.fn<() => void>(() => {
      if (failing === 'provider') throw failure;
    });
    const releaseConsumer = vi.fn<() => Promise<void>>(async () => {
      await resume.promise;
      if (failing === 'consumer') throw failure;
    });
    const report = vi.fn<(error: unknown) => void>();
    const host = createHost({
      shutdownDeadline: afterMilliseconds(shutdownTimeoutMilliseconds),
      onError: report,
    });
    const initial = host.change();
    stagePlugin(initial, {
      name: 'root',
      provides: { root },
      setup({ lifetime }) {
        lifetime.defer(releaseRoot);
        return { root: 1 };
      },
    });
    stagePlugin(initial, {
      name: 'provider',
      requires: { root },
      provides: { provider },
      setup({ lifetime, dependencies }) {
        lifetime.defer(releaseProvider);
        return { provider: dependencies.root };
      },
    });
    stagePlugin(initial, {
      name: 'consumer',
      requires: { provider },
      setup({ lifetime }) {
        lifetime.defer(releaseConsumer);
      },
    });
    await host.apply(await host.plan(initial));
    await host.start();
    const stopping = host.stop().catch((error: unknown) => error);
    try {
      await vi.advanceTimersByTimeAsync(shutdownTimeoutMilliseconds);
      expect(await stopping).toMatchObject({ code: 'HOST_QUARANTINED' });
      const revision = host.stateRevision;
      expect(report).not.toHaveBeenCalled();
      expect(releaseProvider).not.toHaveBeenCalled();
      resume.resolve();
      await vi.runAllTimersAsync();
      expect(report).toHaveBeenCalledOnce();
      expect(errorTree(report.mock.calls[0]![0])).toContain(failure);
      expect(report.mock.calls[0]![0]).toMatchObject({
        code: 'HOST_QUARANTINED',
        details: { phase: 'release', stateRevision: revision, affectedInstallations: [failing] },
      });
      expect(releaseConsumer).toHaveBeenCalledOnce();
      expect(releaseProvider).toHaveBeenCalledTimes(failing === 'provider' ? 1 : 0);
      expect(releaseRoot).not.toHaveBeenCalled();
      const snapshot = host.diagnostics.get();
      expect(snapshot.status).toBe('quarantined');
      expect(snapshot.stateRevision).toBe(revision);
      expect(host.instances.get().map(({ installation }) => installation)).toEqual(
        failing === 'consumer' ? ['root', 'provider', 'consumer'] : ['root', 'provider'],
      );
      expect(JSON.stringify(snapshot.error)).toContain('SHUTDOWN_TIMEOUT');
      expect(JSON.stringify(snapshot.error)).toContain(failure.message);
      await expect(host.stop()).rejects.toMatchObject({ code: 'HOST_QUARANTINED' });
      expect(releaseConsumer).toHaveBeenCalledOnce();
      expect(releaseProvider).toHaveBeenCalledTimes(failing === 'provider' ? 1 : 0);
      expect(report).toHaveBeenCalledOnce();
    } finally {
      resume.resolve();
      await vi.runAllTimersAsync();
      await stopping;
    }
  },
);

it('adds a failure that arrives while the quarantine is still releasing to its one report', async () => {
  const value = service<number>('quarantine-progress/deferred-failure');
  const resumeBorrow = Promise.withResolvers<void>();
  const resumeCleanup = Promise.withResolvers<void>();
  const cleanupEntered = Promise.withResolvers<void>();
  const deferredFailure = new Error('borrowed cleanup failed');
  const { host, initial, report, reported, releaseFailure, releaseEarly } = quarantineFixture();
  stagePlugin(initial, {
    name: 'borrowed',
    provides: { value },
    setup({ lifetime }) {
      lifetime.defer(() => {
        throw deferredFailure;
      });
      return { value: 1 };
    },
  });
  stagePlugin(initial, {
    name: 'cleaning',
    setup({ lifetime }) {
      lifetime.defer(async () => {
        cleanupEntered.resolve();
        await resumeCleanup.promise;
      });
    },
  });
  await host.apply(await host.plan(initial));
  await host.start();
  const borrowing = host.use(value, () => resumeBorrow.promise);
  try {
    await expect(releaseEarly()).rejects.toBe(releaseFailure);
    const { stateRevision, error } = host.diagnostics.get();
    await cleanupEntered.promise;
    resumeBorrow.resolve();
    await borrowing;
    await setImmediate();
    const later = host.diagnostics.get();
    expect(error?.errors).toMatchObject([{ message: releaseFailure.message }]);
    expect(later.error?.errors?.[0]).toBe(error?.errors?.[0]);
    expect(later.error?.errors?.[1]).toMatchObject({ message: deferredFailure.message });
    expect(later.stateRevision).toBe(stateRevision);
    expect(report).not.toHaveBeenCalled();
  } finally {
    resumeBorrow.resolve();
    resumeCleanup.resolve();
    await borrowing;
  }
  expect(await reported).toMatchObject({
    code: 'HOST_QUARANTINED',
    details: { phase: 'release', affectedInstallations: ['releasing', 'borrowed', 'cleaning'] },
    cause: { errors: [releaseFailure, deferredFailure] },
  });
  expect(report).toHaveBeenCalledOnce();
});

function quarantineFixture(options: Pick<HostOptions, 'shutdownDeadline'> = {}) {
  const reported = Promise.withResolvers<unknown>();
  const report = vi.fn<(error: unknown) => void>(reported.resolve);
  const releaseFailure = new Error('Independent resource release failed');
  let early!: AsyncDisposable;
  const host = createHost({ ...options, onError: report });
  const initial = host.change();
  stagePlugin(initial, {
    name: 'releasing',
    setup({ lifetime }) {
      early = lifetime.defer(() => {
        throw releaseFailure;
      });
    },
  });
  return {
    host,
    initial,
    report,
    reported: reported.promise,
    releaseFailure,
    releaseEarly: () => early[Symbol.asyncDispose](),
  };
}

it('returns every failure through the command that a quarantine interrupts while it rolls back', async () => {
  const candidateCleanupEntered = Promise.withResolvers<void>();
  const allowCandidateCleanup = Promise.withResolvers<void>();
  const independentCleanupEntered = Promise.withResolvers<void>();
  const allowIndependentCleanup = Promise.withResolvers<void>();
  const setupFailure = new Error('Candidate setup failed');
  const previousSetup = vi.fn<() => void>();
  const { host, initial, report, releaseFailure, releaseEarly } = quarantineFixture();
  stagePlugin(initial, { name: 'changing', setup: previousSetup });
  stagePlugin(initial, {
    name: 'independent',
    setup({ lifetime }) {
      lifetime.defer(async () => {
        independentCleanupEntered.resolve();
        await allowIndependentCleanup.promise;
      });
    },
  });
  await host.apply(await host.plan(initial));
  await host.start();
  const revision = host.stateRevision;
  const change = host.change();
  change.replace(host.installation('changing')!, {
    plugin: definePlugin({
      name: 'changing',
      setup({ lifetime }) {
        lifetime.defer(async () => {
          candidateCleanupEntered.resolve();
          await allowCandidateCleanup.promise;
        });
        throw setupFailure;
      },
    }),
  });
  const settled = vi.fn<(error: unknown) => unknown>((error) => error);
  const applying = host.apply(await host.plan(change)).catch(settled);
  await candidateCleanupEntered.promise;
  await expect(releaseEarly()).rejects.toBe(releaseFailure);
  await independentCleanupEntered.promise;
  allowCandidateCleanup.resolve();
  try {
    await setImmediate();
    expect(settled).not.toHaveBeenCalled();
    expect(host.status).toBe('quarantined');
  } finally {
    allowIndependentCleanup.resolve();
  }
  expect(await applying).toMatchObject({
    code: 'HOST_QUARANTINED',
    details: {
      outcome: 'quarantined',
      phase: 'prepare',
      stateRevision: revision + 1,
      affectedInstallations: ['changing'],
    },
    cause: { errors: [setupFailure, releaseFailure] },
  });
  expect(previousSetup).toHaveBeenCalledOnce();
  expect(report).not.toHaveBeenCalled();
  expect(host.stateRevision).toBe(revision + 1);
});

it('returns a quarantine that begins while a command stops Instances through that command', async () => {
  const cleanupEntered = Promise.withResolvers<void>();
  const allowCleanup = Promise.withResolvers<void>();
  const nextSetup = vi.fn<() => void>();
  const { host, initial, report, releaseFailure, releaseEarly } = quarantineFixture();
  stagePlugin(initial, {
    name: 'changing',
    setup({ lifetime }) {
      lifetime.defer(async () => {
        cleanupEntered.resolve();
        await allowCleanup.promise;
      });
    },
  });
  await host.apply(await host.plan(initial));
  await host.start();
  const change = host.change();
  change.replace(host.installation('changing')!, {
    plugin: definePlugin({ name: 'changing', setup: nextSetup }),
  });
  const applying = host.apply(await host.plan(change)).catch((error: unknown) => error);
  await cleanupEntered.promise;
  await expect(releaseEarly()).rejects.toBe(releaseFailure);
  allowCleanup.resolve();
  expect(await applying).toMatchObject({
    code: 'HOST_QUARANTINED',
    details: { phase: 'stop', affectedInstallations: ['changing'] },
    cause: { errors: [releaseFailure] },
  });
  expect(nextSetup).not.toHaveBeenCalled();
  expect(report).not.toHaveBeenCalled();
});

it('still joins a running setup when the caller withdraws after quarantine', async () => {
  const { host, initial, report, releaseFailure, releaseEarly } = quarantineFixture();
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  stagePlugin(initial, { name: 'finished', setup() {} });
  stagePlugin(initial, {
    name: 'pending',
    async setup({ lifetime }) {
      const signal = lifetime.signal;
      entered.resolve();
      await resume.promise;
      signal.throwIfAborted();
    },
  });
  await host.apply(await host.plan(initial));
  const caller = createCancellation();
  const settled = vi.fn<(error: unknown) => unknown>((error) => error);
  const starting = host.start(caller.signal).catch(settled);
  await entered.promise;
  const peerReleased = whenQuarantineRetains(host, ['releasing', 'pending']);
  await expect(releaseEarly()).rejects.toBe(releaseFailure);
  await peerReleased;
  caller.abort();
  await setImmediate();
  expect(settled).not.toHaveBeenCalled();
  resume.resolve();
  expect(await starting).toMatchObject({
    code: 'HOST_QUARANTINED',
    details: { phase: 'prepare' },
    cause: { errors: [releaseFailure] },
  });
  expect(report).not.toHaveBeenCalled();
});

it('ends the command at the quarantine deadline and reports a later setup failure by itself', async () => {
  vi.useFakeTimers();
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const releaseCandidate = vi.fn<() => void>();
  const setupFailure = new Error('Preparation failed after quarantine began');
  const { host, initial, report, releaseFailure, releaseEarly } = quarantineFixture({
    shutdownDeadline: afterMilliseconds(shutdownTimeoutMilliseconds),
  });
  stagePlugin(initial, {
    name: 'pending',
    async setup({ lifetime }) {
      lifetime.defer(releaseCandidate);
      entered.resolve();
      await resume.promise;
      throw setupFailure;
    },
  });
  await host.apply(await host.plan(initial));
  const starting = host.start().catch((error: unknown) => error);
  await entered.promise;
  await expect(releaseEarly()).rejects.toBe(releaseFailure);
  try {
    await vi.advanceTimersByTimeAsync(shutdownTimeoutMilliseconds);
    expect(await starting).toMatchObject({
      code: 'HOST_QUARANTINED',
      cause: { errors: [releaseFailure, { code: 'SHUTDOWN_TIMEOUT' }] },
    });
    expect(releaseCandidate).not.toHaveBeenCalled();
    expect(report).not.toHaveBeenCalled();
  } finally {
    const drained = whenQuarantineRetains(host, ['releasing']);
    resume.resolve();
    await drained;
  }
  expect(releaseCandidate).toHaveBeenCalledOnce();
  expect(report).toHaveBeenCalledOnce();
  expect(report.mock.calls[0]![0]).toMatchObject({
    code: 'HOST_QUARANTINED',
    details: { phase: 'prepare', affectedInstallations: ['pending'] },
    cause: setupFailure,
  });
  expect(host.diagnostics.get().error?.errors).toHaveLength(3);
});

it.each(['child', 'cleanup'] as const)(
  'quarantines early %s release failure and retains its providers',
  async (kind) => {
    const provider = service<number>('early-release/provider');
    const value = service<number>('early-release/value');
    const failure = new Error('owned resource was not released');
    const releaseFailed = vi.fn<() => never>(() => {
      throw failure;
    });
    const releaseProvider = vi.fn<() => void>();
    const releaseIndependent = vi.fn<() => void>();
    const reported = Promise.withResolvers<unknown>();
    const report = vi.fn<(error: unknown) => void>((error) => reported.resolve(error));
    let early!: AsyncDisposable;
    const host = createHost({ onError: report });
    const initial = host.change();
    stagePlugin(initial, {
      name: 'provider',
      provides: { provider },
      setup({ lifetime }) {
        lifetime.defer(releaseProvider);
        return { provider: 7 };
      },
    });
    stagePlugin(initial, {
      name: 'owner',
      requires: { provider },
      provides: { value },
      setup({ lifetime, dependencies }) {
        if (kind === 'child') {
          const child = lifetime.child('failed-resource');
          child.defer(releaseFailed);
          early = child;
        } else early = lifetime.defer(releaseFailed);
        return { value: dependencies.provider };
      },
    });
    stagePlugin(initial, {
      name: 'independent',
      setup({ lifetime }) {
        lifetime.defer(releaseIndependent);
      },
    });
    await host.apply(await host.plan(initial));
    await host.start();
    const revision = host.stateRevision;
    const plan = await host.plan(host.change());
    await expect(early[Symbol.asyncDispose]()).rejects.toBeDefined();
    expect(host.status).toBe('quarantined');
    await expect(host.use(value, (current) => current)).rejects.toMatchObject({
      code: 'HOST_QUARANTINED',
    });
    await expect(host.apply(plan)).rejects.toMatchObject({ code: 'HOST_QUARANTINED' });
    await expect(reported.promise).resolves.toMatchObject({ code: 'HOST_QUARANTINED' });
    expect(host.stateRevision).toBe(revision + 1);
    expect(releaseIndependent).toHaveBeenCalledOnce();
    expect(releaseProvider).not.toHaveBeenCalled();
    expect(releaseFailed).toHaveBeenCalledOnce();
    expect(report).toHaveBeenCalledOnce();
    expect(host.instances.get()).toMatchObject([
      { installation: 'provider', lifetime: { phase: 'sealed' } },
      { installation: 'owner', lifetime: { phase: 'quarantined' } },
    ]);
    await expect(host.stop()).rejects.toMatchObject({ code: 'HOST_QUARANTINED' });
    expect(releaseFailed).toHaveBeenCalledOnce();
  },
);

it('counts independent cleanup failures even when both resources throw the same object', async () => {
  const reported = Promise.withResolvers<unknown>();
  const report = vi.fn<(error: unknown) => void>(reported.resolve);
  const host = createHost({ onError: report });
  const failure = new Error('shared cause');
  const release = vi.fn<() => never>(() => {
    throw failure;
  });
  let early!: AsyncDisposable;
  await installPlugin(host, {
    name: 'owner',
    setup({ lifetime }) {
      const child = lifetime.child('nested');
      early = child.defer(release);
      child.defer(release);
    },
  });
  await host.start();
  await expect(early[Symbol.asyncDispose]()).rejects.toBe(failure);
  const quarantine = await reported.promise;
  expect(release).toHaveBeenCalledTimes(2);
  expect(errorTree(quarantine).filter((cause) => cause === failure)).toHaveLength(2);
  expect(report).toHaveBeenCalledOnce();
});

it('does not commit a candidate after its early child release fails during preparation', async () => {
  const failure = new Error('candidate child release failed');
  const releaseProvider = vi.fn<() => void>();
  const provider = service<number>('preparing-release/provider');
  const setupLater = vi.fn<() => void>();
  const value = service<number>('preparing-release/value');
  const host = createHost({ onError() {} });
  const initial = host.change();
  stagePlugin(initial, {
    name: 'provider',
    provides: { provider },
    setup({ lifetime }) {
      lifetime.defer(releaseProvider);
      return { provider: 7 };
    },
  });
  stagePlugin(initial, {
    name: 'owner',
    requires: { provider },
    provides: { value },
    async setup({ lifetime, dependencies }) {
      const child = lifetime.child('failed-child');
      child.defer(() => {
        throw failure;
      });
      await child[Symbol.asyncDispose]().catch(() => undefined);
      return { value: dependencies.provider };
    },
  });
  stagePlugin(initial, {
    name: 'later',
    requires: { value },
    setup: setupLater,
  });
  await host.apply(await host.plan(initial));
  await expect(host.start()).rejects.toMatchObject({ code: 'HOST_QUARANTINED' });
  expect(host.status).toBe('quarantined');
  expect(setupLater).not.toHaveBeenCalled();
  expect(releaseProvider).not.toHaveBeenCalled();
  expect(host.instances.get().map((entry) => entry.installation)).toEqual(['provider', 'owner']);
});

it('starts no more setups after a failed release quarantines the Host during preparation', async () => {
  const value = service<number>('preparation/value');
  const gate = Promise.withResolvers<void>();
  const consumer = vi.fn<() => void>();
  const host = createHost({ onError() {} });
  const change = host.change();
  stagePlugin(change, {
    name: 'provider',
    provides: { value },
    setup: () => gate.promise.then(() => ({ value: 1 })),
  });
  stagePlugin(change, {
    name: 'failing',
    async setup({ lifetime }) {
      const resource = lifetime.defer(() => {
        gate.resolve();
        throw new Error('resource cannot close');
      });
      await resource[Symbol.asyncDispose]();
    },
  });
  stagePlugin(change, { name: 'consumer', requires: { value }, setup: consumer });
  await host.apply(await host.plan(change));
  await expect(host.start()).rejects.toMatchObject({ code: 'HOST_QUARANTINED' });
  expect(consumer).not.toHaveBeenCalled();
});

it('blocks an active transition when an unaffected Instance loses a cleanup obligation', async () => {
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const releaseCandidate = vi.fn<() => void>();
  const value = service<number>('concurrent-release/value');
  let lifetime!: LifetimeContext;
  let early!: AsyncDisposable;
  const host = createHost({ onError() {} });
  const initial = host.change();
  stagePlugin(initial, {
    name: 'failing',
    setup(context) {
      early = context.lifetime.defer(() => {
        throw new Error('early cleanup failed');
      });
    },
  });
  stagePlugin(initial, {
    name: 'changing',
    provides: { value },
    setup: () => ({ value: 1 }),
  });
  await host.apply(await host.plan(initial));
  await host.start();
  const change = host.change();
  change.replace(host.installation('changing')!, {
    plugin: definePlugin({
      name: 'changing',
      provides: { value },
      async setup(context) {
        lifetime = context.lifetime;
        lifetime.defer(releaseCandidate);
        entered.resolve();
        await resume.promise;
        return { value: 2 };
      },
    }),
  });
  const applying = host.apply(await host.plan(change)).catch((error: unknown) => error);
  await entered.promise;
  await expect(early[Symbol.asyncDispose]()).rejects.toBeDefined();
  const revision = host.stateRevision;
  expect(host.status).toBe('quarantined');
  expect(lifetime.signal.aborted).toBe(true);
  resume.resolve();
  expect(await applying).toMatchObject({ code: 'HOST_QUARANTINED' });
  expect(releaseCandidate).toHaveBeenCalledOnce();
  expect(host.stateRevision).toBe(revision);
  expect(host.status).toBe('quarantined');
  await expect(host.use(value, (current) => current)).rejects.toMatchObject({
    code: 'HOST_QUARANTINED',
  });
});

it('keeps cleanup outcome authority out of a rethrown quarantine error', async () => {
  const failedHost = createHost();
  await installPlugin(
    failedHost,
    {
      name: 'owned.previous-cleanup-failure',
      setup(context) {
        context.lifetime.defer(() => {
          throw new Error('previous cleanup failed');
        });
        throw new Error('previous setup failed');
      },
    },
    'failure',
  );
  const historical = await failedHost.start().catch((error: unknown) => error);
  const value = service<number>('owned/cleanup-outcome');
  const original = definePlugin({
    name: 'owned.cleanup-outcome',
    provides: { value },
    setup: () => ({ value: 1 }),
  });
  await using host = createHost();
  const initial = host.change();
  initial.install('owner', { plugin: original });
  await host.apply(await host.plan(initial));
  const installation = host.installation('owner')!;
  await host.start();
  const change = host.change();
  change.replace(installation, {
    plugin: definePlugin({
      name: original.name,
      provides: { value },
      setup() {
        throw historical;
      },
    }),
  });
  const rejected = await host.apply(await host.plan(change)).catch((error: unknown) => error);
  expect(rejected).toMatchObject({ code: 'TRANSITION_FAILED', details: { outcome: 'restored' } });
  expect(Object.is((rejected as Error).cause, historical)).toBe(true);
  expect(host.status).toBe('running');
  expect(await host.use(value, (current) => current)).toBe(1);
  expect(installation.status).toBe('running');
});
