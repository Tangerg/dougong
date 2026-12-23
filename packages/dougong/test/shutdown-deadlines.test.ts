import { errorTree } from '../../../shared/test-support/error-tree';
import { afterMilliseconds } from '../../../shared/test-support/deadline';
import { whenQuarantineRetains } from '../../../shared/test-support/quarantine';
import { setImmediate } from 'node:timers/promises';
import { afterEach, expect, it, vi } from 'vitest';
import { createHost, definePlugin, type ChildLifetime, type InstanceSnapshot } from '../src';
import { service } from 'dougong/contracts';
import { installPlugin, stagePlugin } from '../../../shared/test-support/plugins';

afterEach(() => vi.useRealTimers());

const shutdownTimeoutMilliseconds = 10;
const rootShutdownDelayMilliseconds = 5;

it('publishes the child deadline in the first quarantine snapshot', async () => {
  vi.useFakeTimers();
  const pending = Promise.withResolvers<void>();
  let child!: ChildLifetime;
  const host = createHost({
    shutdownDeadline: afterMilliseconds(shutdownTimeoutMilliseconds),
    onError: () => undefined,
  });
  await installPlugin(host, {
    name: 'owner',
    setup({ lifetime }) {
      child = lifetime.child('session');
      child.defer(() => pending.promise);
    },
  });
  await host.start();
  let firstQuarantine: InstanceSnapshot | undefined;
  using _subscription = host.diagnostics.subscribe(() => {
    if (host.status === 'quarantined') firstQuarantine ??= host.instances.get()[0];
  });
  const closing = child[Symbol.asyncDispose]().catch((error: unknown) => error);
  try {
    await vi.advanceTimersByTimeAsync(shutdownTimeoutMilliseconds);
    expect(await closing).toMatchObject({ code: 'SHUTDOWN_TIMEOUT' });
    expect(firstQuarantine?.lifetime.children[0]).toMatchObject({
      label: 'session',
      phase: 'quarantined',
      unresolved: [{ kind: 'shutdown', error: { code: 'SHUTDOWN_TIMEOUT' } }],
    });
  } finally {
    pending.resolve();
    await vi.runAllTimersAsync();
  }
});

it.each([
  { operation: 'stop', finishBeforeRootDeadline: true },
  { operation: 'update', finishBeforeRootDeadline: false },
] as const)(
  'quarantines a child deadline during $operation (finishes before root deadline: $finishBeforeRootDeadline)',
  async ({ operation, finishBeforeRootDeadline }) => {
    vi.useFakeTimers();
    const value = service<number>('shutdown-deadline/provider');
    const release = Promise.withResolvers<void>();
    const report = vi.fn<(error: unknown) => void>();
    const releaseChild = vi.fn<() => Promise<void>>(() => release.promise);
    const releaseParent = vi.fn<() => void>();
    const releaseProvider = vi.fn<() => void>();
    const releaseIndependent = vi.fn<() => void>();
    const replacementSetup = vi.fn<() => void>();
    let child!: ChildLifetime;
    const host = createHost({
      shutdownDeadline: afterMilliseconds(shutdownTimeoutMilliseconds),
      onError: report,
    });
    const initial = host.change();
    stagePlugin(initial, {
      name: 'provider',
      provides: { value },
      setup({ lifetime }) {
        lifetime.defer(releaseProvider);
        return { value: 1 };
      },
    });
    stagePlugin(initial, {
      name: 'owner',
      requires: { value },
      setup({ lifetime }) {
        lifetime.defer(releaseParent);
        child = lifetime.child('pending-child');
        child.defer(releaseChild);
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
    const change = host.change();
    change.replace(host.installation('owner')!, {
      plugin: definePlugin({ name: 'replacement', setup: replacementSetup }),
    });
    const replacement = await host.plan(change);
    const closingChild = child[Symbol.asyncDispose]().catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(rootShutdownDelayMilliseconds);
    const transition = (operation === 'stop' ? host.stop() : host.apply(replacement)).catch(
      (error: unknown) => error,
    );

    try {
      await vi.advanceTimersByTimeAsync(
        shutdownTimeoutMilliseconds - rootShutdownDelayMilliseconds,
      );
      expect(await closingChild).toMatchObject({ code: 'SHUTDOWN_TIMEOUT' });
      expect(host.status).toBe('quarantined');
      expect(host.stateRevision).toBe(revision + 1);
      expect(releaseIndependent).toHaveBeenCalledOnce();
      await expect(host.use(value, (current) => current)).rejects.toMatchObject({
        code: 'HOST_QUARANTINED',
      });
      if (!finishBeforeRootDeadline) {
        await vi.advanceTimersByTimeAsync(rootShutdownDelayMilliseconds);
        await transition;
      }
      expect(releaseParent).not.toHaveBeenCalled();
      expect(releaseProvider).not.toHaveBeenCalled();
      release.resolve();
      await vi.advanceTimersByTimeAsync(0);
      expect(await transition).toMatchObject({
        code: 'HOST_QUARANTINED',
        details: { phase: 'stop' },
        cause: {
          errors: finishBeforeRootDeadline
            ? [{ code: 'SHUTDOWN_TIMEOUT' }]
            : [{ code: 'SHUTDOWN_TIMEOUT' }, { code: 'SHUTDOWN_TIMEOUT' }],
        },
      });
      expect(host.status).toBe('quarantined');
      expect(host.stateRevision).toBe(revision + 1);
      expect(releaseChild).toHaveBeenCalledOnce();
      expect(releaseParent).toHaveBeenCalledOnce();
      expect(releaseProvider).toHaveBeenCalledOnce();
      expect(replacementSetup).not.toHaveBeenCalled();
      expect(report).not.toHaveBeenCalled();
      expect(host.instances.get()).toEqual([]);
      await expect(host.start()).rejects.toMatchObject({ code: 'HOST_QUARANTINED' });
      await expect(host.apply(replacement)).rejects.toMatchObject({ code: 'HOST_QUARANTINED' });
      expect(host.stateRevision).toBe(revision + 1);
    } finally {
      release.resolve();
      await vi.runAllTimersAsync();
      await transition;
      if (host.status !== 'quarantined') await host.stop();
    }
  },
);

it('gives each wait one deadline, shared by the children that leave with their parent', async () => {
  const alarms: Array<() => void> = [];
  const release = Promise.withResolvers<void>();
  const report = vi.fn<(error: unknown) => void>();
  let child!: ChildLifetime;
  const host = createHost({
    shutdownDeadline(expire) {
      alarms.push(expire);
      return { [Symbol.dispose]() {} };
    },
    onError: report,
  });
  await installPlugin(host, {
    name: 'owner',
    setup({ lifetime }) {
      child = lifetime.child('nested');
      child.child('leaf').defer(() => release.promise);
    },
  });
  await host.start();
  const stopping = host.stop().catch((error: unknown) => error);
  await setImmediate();
  expect(alarms).toHaveLength(1);
  const closingChild = child[Symbol.asyncDispose]().catch((error: unknown) => error);
  expect(alarms).toHaveLength(2);
  try {
    alarms[1]!();
    const timeout = await closingChild;
    expect(timeout).toMatchObject({ code: 'SHUTDOWN_TIMEOUT' });
    expect(host.instances.get()[0]?.lifetime).toMatchObject({
      phase: 'disposing',
      unresolved: [],
      children: [
        {
          phase: 'quarantined',
          unresolved: [{ kind: 'shutdown' }],
          children: [{ phase: 'disposing', cleanups: 1, unresolved: [] }],
        },
      ],
    });
    release.resolve();
    expect(await stopping).toMatchObject({
      code: 'HOST_QUARANTINED',
      cause: { errors: [timeout] },
    });
    expect(host.instances.get()).toEqual([]);
    expect(report).not.toHaveBeenCalled();
  } finally {
    release.resolve();
    await stopping;
  }
});

it('needs no deadline to join a shutdown that has already ended', async () => {
  const schedule = vi.fn<() => Disposable>(() => ({ [Symbol.dispose]() {} }));
  const failure = new Error('still held');
  let failed!: ChildLifetime;
  let released!: ChildLifetime;
  const host = createHost({ shutdownDeadline: schedule });
  await installPlugin(host, {
    name: 'owner',
    setup({ lifetime }) {
      failed = lifetime.child('failed');
      failed.defer(() => {
        throw failure;
      });
      released = lifetime.child('released');
    },
  });
  await host.start();
  await expect(host.stop()).rejects.toMatchObject({ cause: { errors: [failure] } });
  expect(schedule).toHaveBeenCalledOnce();
  await expect(failed[Symbol.asyncDispose]()).rejects.toMatchObject({ errors: [failure] });
  await expect(released[Symbol.asyncDispose]()).resolves.toBeUndefined();
  expect(schedule).toHaveBeenCalledOnce();
});

it('returns a root deadline through its owning command without a second quarantine report', async () => {
  vi.useFakeTimers();
  const release = Promise.withResolvers<void>();
  const report = vi.fn<(error: unknown) => void>();
  const cleanup = vi.fn<() => Promise<void>>(() => release.promise);
  const host = createHost({
    shutdownDeadline: afterMilliseconds(shutdownTimeoutMilliseconds),
    onError: report,
  });
  await installPlugin(host, {
    name: 'owner',
    setup({ lifetime }) {
      lifetime.defer(cleanup);
    },
  });
  await host.start();
  const revision = host.stateRevision;
  const stopping = host.stop().catch((error: unknown) => error);
  try {
    await vi.advanceTimersByTimeAsync(shutdownTimeoutMilliseconds);
    expect(await stopping).toMatchObject({
      code: 'HOST_QUARANTINED',
      details: { phase: 'stop' },
    });
    expect(host.stateRevision).toBe(revision + 1);
    expect(report).not.toHaveBeenCalled();
    release.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(host.stateRevision).toBe(revision + 1);
    expect(host.instances.get()).toEqual([]);
    expect(cleanup).toHaveBeenCalledOnce();
    expect(report).not.toHaveBeenCalled();
  } finally {
    release.resolve();
    await vi.runAllTimersAsync();
    await stopping;
  }
});

it.each(['before', 'after'] as const)(
  'shows a cleanup that failed %s the deadline while the next cleanup is still running',
  async (order) => {
    vi.useFakeTimers();
    const fail = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    const failed = new Error('unreleased');
    const report = vi.fn<(error: unknown) => void>();
    const host = createHost({
      shutdownDeadline: afterMilliseconds(shutdownTimeoutMilliseconds),
      onError: report,
    });
    await installPlugin(host, {
      name: 'owner',
      setup({ lifetime }) {
        lifetime.defer(() => {
          started.resolve();
          return finish.promise;
        });
        lifetime.defer(async () => {
          await fail.promise;
          throw failed;
        });
      },
    });
    await host.start();
    const stopping = host.stop().catch((error: unknown) => error);
    const timeout = { code: 'SHUTDOWN_TIMEOUT' };
    try {
      if (order === 'before') fail.resolve();
      await vi.advanceTimersByTimeAsync(shutdownTimeoutMilliseconds);
      expect(await stopping).toMatchObject({
        cause: { errors: order === 'before' ? [failed, timeout] : [timeout] },
      });
      if (order === 'after') fail.resolve();
      await started.promise;
      const cleanup = { kind: 'cleanup', error: { message: 'unreleased' } };
      const shutdown = { kind: 'shutdown', error: timeout };
      expect(host.instances.get()[0]?.lifetime.unresolved).toMatchObject(
        order === 'before' ? [cleanup, shutdown] : [shutdown, cleanup],
      );
    } finally {
      fail.resolve();
      finish.resolve();
      await vi.runAllTimersAsync();
    }
    expect(report.mock.calls).toMatchObject(order === 'before' ? [] : [[{ cause: failed }]]);
  },
);

it('reports only new failures when cleanup outlives an early failure and a deadline', async () => {
  vi.useFakeTimers();
  const early = new Error('early release');
  const late = new Error('late release');
  const release = Promise.withResolvers<void>();
  const report = vi.fn<(error: unknown) => void>();
  let handle!: AsyncDisposable;
  const host = createHost({
    shutdownDeadline: afterMilliseconds(shutdownTimeoutMilliseconds),
    onError: report,
  });
  await installPlugin(host, {
    name: 'owner',
    setup({ lifetime }) {
      handle = lifetime.defer(() => {
        throw early;
      });
      lifetime.defer(async () => {
        await release.promise;
        throw late;
      });
    },
  });
  await host.start();
  try {
    await expect(handle[Symbol.asyncDispose]()).rejects.toBe(early);
    await vi.advanceTimersByTimeAsync(shutdownTimeoutMilliseconds);
    expect(report).toHaveBeenCalledOnce();
    const first = errorTree(report.mock.calls[0]![0]);
    expect(first).toContain(early);
    expect(first).toContainEqual(expect.objectContaining({ code: 'SHUTDOWN_TIMEOUT' }));
  } finally {
    release.resolve();
    await vi.runAllTimersAsync();
  }
  expect(report).toHaveBeenCalledTimes(2);
  const second = errorTree(report.mock.calls[1]![0]);
  expect(second).toContain(late);
  expect(second).not.toContain(early);
  await expect(handle[Symbol.asyncDispose]()).rejects.toBe(early);
  expect(host.instances.get()[0]?.lifetime.unresolved).toHaveLength(2);
});

it('keeps a later child timeout after the root has already timed out', async () => {
  const alarms: Array<() => void> = [];
  const armed = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const report = vi.fn<(error: unknown) => void>();
  const host = createHost({
    shutdownDeadline(expire) {
      alarms.push(expire);
      if (alarms.length === 2) armed.resolve();
      return { [Symbol.dispose]() {} };
    },
    onError: report,
  });
  let child!: ChildLifetime;
  await installPlugin(host, {
    name: 'owner',
    setup({ lifetime }) {
      child = lifetime.child('session');
      child.defer(() => release.promise);
    },
  });
  await host.start();
  const closing = child[Symbol.asyncDispose]();
  const stopping = host.stop();
  await armed.promise;
  try {
    alarms[1]!();
    await expect(stopping).rejects.toMatchObject({ code: 'HOST_QUARANTINED' });
    const initial = host.diagnostics.get();
    alarms[0]!();
    const failure = await closing.catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: 'SHUTDOWN_TIMEOUT' });
    expect(report).toHaveBeenCalledOnce();
    expect(errorTree(report.mock.calls[0]![0])).toContain(failure);
    expect(initial.error?.errors).toHaveLength(1);
    expect(host.diagnostics.get().error?.errors).toHaveLength(2);
    expect(host.stateRevision).toBe(initial.stateRevision);
  } finally {
    release.resolve();
  }
});

it('reserves all joins before calling a scheduler and revokes retained callbacks before disposal', async () => {
  const callbacks: Array<() => void> = [];
  const dispose = vi.fn<() => void>();
  let child!: ChildLifetime;
  let reentered: PromiseLike<void> | undefined;
  const host = createHost({
    shutdownDeadline(expire) {
      callbacks.push(expire);
      reentered = child[Symbol.asyncDispose]();
      return {
        [Symbol.dispose]() {
          expire();
          dispose();
        },
      };
    },
  });
  await installPlugin(host, {
    name: 'scheduled',
    setup({ lifetime }) {
      child = lifetime.child('child');
    },
  });
  await host.start();
  await host.stop();
  await reentered;
  expect(callbacks).toHaveLength(2);
  expect(dispose).toHaveBeenCalledTimes(2);
  for (const expire of callbacks) expire();
  expect(host.status).toBe('stopped');
  expect(host.instances.get()).toEqual([]);
});

it.each([
  { trigger: 'child', alarms: 2, parentReleases: 0 },
  { trigger: 'root', alarms: 1, parentReleases: 1 },
] as const)(
  'retains a failed alarm release during $trigger shutdown and reports it through its owner',
  async ({ trigger, alarms, parentReleases }) => {
    const failure = new Error('alarm still active');
    const releaseParent = vi.fn<() => void>();
    const reported = Promise.withResolvers<unknown>();
    const report = vi.fn<(error: unknown) => void>(reported.resolve);
    const disarm = vi.fn<() => void>(() => {
      throw failure;
    });
    let child!: ChildLifetime;
    const host = createHost({
      shutdownDeadline: () => ({ [Symbol.dispose]: disarm }),
      onError: report,
    });
    await installPlugin(host, {
      name: 'owner',
      setup({ lifetime }) {
        lifetime.defer(releaseParent);
        child = lifetime.child('session');
      },
    });
    await host.start();
    const closing = trigger === 'child' ? child[Symbol.asyncDispose]() : host.stop();
    const error = await closing.catch((reason: unknown) => reason);
    expect(errorTree(error)).toContain(failure);
    expect(host.status).toBe('quarantined');
    const quarantine = trigger === 'child' ? await reported.promise : error;
    expect(quarantine).toMatchObject({
      code: 'HOST_QUARANTINED',
      details: { phase: trigger === 'child' ? 'release' : 'stop' },
    });
    expect(report).toHaveBeenCalledTimes(trigger === 'child' ? 1 : 0);
    const alarm = { kind: 'shutdown', error: { message: failure.message } };
    expect(host.instances.get()[0]?.lifetime).toMatchObject({
      phase: 'quarantined',
      unresolved: [alarm],
      children: trigger === 'child' ? [{ phase: 'quarantined', unresolved: [alarm] }] : [],
    });
    expect(disarm).toHaveBeenCalledTimes(alarms);
    expect(releaseParent).toHaveBeenCalledTimes(parentReleases);
  },
);

it.each(['register', 'register after expiry', 'dispose'] as const)(
  'quarantines failed deadline %s without skipping resource cleanup',
  async (phase) => {
    const failure = new Error('deadline failed');
    const cleanup = vi.fn<() => void>();
    let stale!: () => void;
    const host = createHost({
      shutdownDeadline(expire) {
        stale = expire;
        if (phase === 'register after expiry') expire();
        if (phase !== 'dispose') throw failure;
        return {
          [Symbol.dispose]() {
            throw failure;
          },
        };
      },
    });
    await installPlugin(host, {
      name: 'scheduled',
      setup({ lifetime }) {
        lifetime.defer(cleanup);
      },
    });
    await host.start();
    const error = await host.stop().catch((error: unknown) => error);
    expect(error).toMatchObject({ code: 'HOST_QUARANTINED' });
    expect(errorTree(error)).toContain(failure);
    expect(cleanup).toHaveBeenCalledOnce();
    const committed = host.diagnostics.get();
    const instances = host.instances.get();
    stale();
    expect(host.diagnostics.get()).toBe(committed);
    expect(host.instances.get()).toBe(instances);
  },
);

it('honors inline expiry once and disarms the returned alarm', async () => {
  const dispose = vi.fn<() => void>();
  const host = createHost({
    shutdownDeadline(expire) {
      expire();
      expire();
      return { [Symbol.dispose]: dispose };
    },
  });
  await installPlugin(host, { name: 'inline', setup() {} });
  await host.start();
  const error = await host.stop().catch((error: unknown) => error);
  expect(error).toMatchObject({ code: 'HOST_QUARANTINED' });
  expect(errorTree(error)).toContainEqual(expect.objectContaining({ code: 'SHUTDOWN_TIMEOUT' }));
  expect(dispose).toHaveBeenCalledOnce();
});

it('rejects an invalid alarm even when the scheduler has already called expire', async () => {
  const host = createHost({
    shutdownDeadline(expire) {
      expire();
      return {} as never;
    },
  });
  await installPlugin(host, { name: 'invalid', setup() {} });
  await host.start();
  const error = await host.stop().catch((error: unknown) => error);
  expect(error).toMatchObject({ code: 'HOST_QUARANTINED' });
  const failures = errorTree(error);
  expect(failures).not.toContainEqual(expect.objectContaining({ code: 'SHUTDOWN_TIMEOUT' }));
  expect(failures).toContainEqual(new TypeError('Deadline scheduler must return a Disposable'));
});

it('accepts a manual deadline only once and keeps joining until real cleanup settles', async () => {
  const armed = Promise.withResolvers<() => void>();
  const release = Promise.withResolvers<void>();
  const dispose = vi.fn<() => void>();
  const messages: unknown[] = [];
  const host = createHost({
    log({ message }) {
      messages.push(message);
    },
    shutdownDeadline(expire) {
      armed.resolve(expire);
      return { [Symbol.dispose]: dispose };
    },
  });
  await installPlugin(host, {
    name: 'manual',
    setup({ lifetime, logger }) {
      lifetime.defer(async () => {
        await release.promise;
        logger.info('finished after deadline');
      });
    },
  });
  await host.start();
  const drained = whenQuarantineRetains(host, []);
  const closing = host.stop();
  const expire = await armed.promise;
  try {
    expire();
    expire();
    await expect(closing).rejects.toMatchObject({ code: 'HOST_QUARANTINED' });
    expect(dispose).not.toHaveBeenCalled();
    expect(host.instances.get()[0]?.lifetime.unresolved).toMatchObject([{ kind: 'shutdown' }]);
  } finally {
    release.resolve();
  }
  await drained;
  expect(dispose).toHaveBeenCalledOnce();
  expect(messages).toEqual(['finished after deadline']);
  expect(host.instances.get()).toEqual([]);
  expect(host.status).toBe('quarantined');
});
