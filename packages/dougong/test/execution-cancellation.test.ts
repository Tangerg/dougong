import { afterMilliseconds } from '../../../shared/test-support/deadline';
import { whenQuarantineRetains } from '../../../shared/test-support/quarantine';
import { cancelledSignal } from '../../../shared/test-support/cancellation';
import { type CancellationSignal, createCancellation } from '../src/index';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createHost, definePlugin, isCancellationReason, isRestoredCancellation } from '../src';
import { service } from 'dougong/contracts';
import { installPlugin, stagePlugin } from '../../../shared/test-support/plugins';

function untilCancelled(signal: CancellationSignal) {
  return new Promise<void>((resolve) => signal.onAbort(() => resolve()));
}

describe('execution cancellation', () => {
  it('rejects cancelled startup without revalidating a committed declaration or running setup', async () => {
    const setup = vi.fn<() => void>();
    const validate = vi.fn<() => { value: undefined }>(() => ({ value: undefined }));
    const host = createHost();
    const initial = host.change();
    initial.install('sample', {
      plugin: definePlugin({
        name: 'sample',
        configuration: { '~standard': { version: 1, vendor: 'test', validate } },
        setup,
      }),
    });
    await host.apply(await host.plan(initial));
    const reason = new Error('cancelled before startup');
    const signal = cancelledSignal(reason);
    const failure = await host.start(signal).catch((error: unknown) => error);
    expect(failure).toBe(reason);
    expect(isCancellationReason(signal, failure)).toBe(true);
    expect(isRestoredCancellation(signal, failure)).toBe(false);
    expect(validate).toHaveBeenCalledOnce();
    expect(setup).not.toHaveBeenCalled();
    expect(host.status).toBe('stopped');
    expect(host.stateRevision).toBe(1);
  });

  it('does not consume a Plan whose execution was cancelled while queued', async () => {
    const host = createHost();
    const change = host.change();
    stagePlugin(change, { name: 'sample', setup() {} });
    const plan = await host.plan(change);
    const controller = createCancellation();
    const applying = host.apply(plan, controller.signal);
    controller.abort();
    await expect(applying).rejects.toBe(controller.signal.reason);
    expect(host.installation('sample')).toBeUndefined();
    await host.apply(plan);
    expect(host.installation('sample')?.status).toBe('stopped');
  });

  it('retires only the cancelled candidate when a stopped Host keeps its revision', async () => {
    await using host = createHost();
    const plugin = definePlugin({ name: 'sample', setup() {} });
    const initial = host.change();
    const installed = initial.install('existing', { plugin, origin: { revision: 'one' } });
    await host.apply(await host.plan(initial));
    const change = host.change();
    change.remove(installed);
    const candidate = change.install('next', { plugin });
    const cancelled = await host.plan(change);
    const other = host.change();
    const accepted = other.install('next', { plugin, origin: { revision: 'two' } });
    const remaining = await host.plan(other);
    const caller = createCancellation();
    using _subscription = host.diagnostics.subscribe(() => {
      if (host.status === 'changing') caller.abort('withdrawn');
    });
    await expect(host.apply(cancelled, caller.signal)).rejects.toBe('withdrawn');
    expect(remaining.revisionSignal.aborted).toBe(false);
    expect([installed.status, candidate.status, accepted.status]).toEqual([
      'stopped',
      'removed',
      'pending',
    ]);
    await host.apply(remaining);
    expect(host.installation('next')).toBe(accepted);
    expect(installed.origin).toEqual({ revision: 'one' });
    expect(accepted.origin).toEqual({ revision: 'two' });
    expect(candidate.status).toBe('removed');
  });

  it('rejects a forwarded signal before consuming a ChangeSet or Plan', async () => {
    await using host = createHost();
    const change = host.change();
    const plugin = definePlugin({ name: 'sample', setup() {} });
    const installation = change.install('sample', { plugin });
    const source = createCancellation();
    const forwarded = new Proxy(source.signal, {
      get: (target, key) => Reflect.get(target, key),
    });
    await expect(host.plan(change, forwarded)).rejects.toThrow(TypeError);
    expect(installation.status).toBe('pending');
    const plan = await host.plan(change);
    expect(() => host.apply(plan, forwarded)).toThrow(TypeError);
    source.abort(new Error('external cancellation'));
    expect(() => host.apply(plan, forwarded)).toThrow(TypeError);
    expect(host.stateRevision).toBe(0);
    const cancelled = host.change();
    const other = cancelled.install('other', { plugin });
    await expect(host.plan(cancelled, source.signal)).rejects.toBe(source.signal.reason);
    expect(other.status).toBe('removed');
    await expect(host.plan(cancelled)).rejects.toMatchObject({ code: 'CHANGE_CONSUMED' });
    await host.apply(plan);
    expect(host.installation('sample')).toBe(installation);
    expect(installation.status).toBe('stopped');
  });

  it('cancels initial planning and rejects its late result without running setup', async () => {
    const entered = Promise.withResolvers<void>();
    const validation = Promise.withResolvers<{ value: undefined }>();
    const setup = vi.fn<() => void>();
    const host = createHost();
    const initial = host.change();
    initial.install('sample', {
      plugin: definePlugin({
        name: 'sample',
        configuration: {
          '~standard': {
            version: 1,
            vendor: 'test',
            validate() {
              entered.resolve();
              return validation.promise;
            },
          },
        },
        setup,
      }),
    });
    const controller = createCancellation();
    const planning = host.plan(initial, controller.signal);
    const reason = new Error('cancel initial validation');
    const outcome = planning.catch((error: unknown) => error);
    await entered.promise;
    controller.abort(reason);
    expect(await outcome).toBe(reason);
    expect(host.status).toBe('stopped');
    validation.resolve({ value: undefined });
    await validation.promise;
    expect(setup).not.toHaveBeenCalled();
    expect(host.stateRevision).toBe(0);
  });

  it('delivers cancellation to setup and joins cleanup before returning', async () => {
    const entered = Promise.withResolvers<void>();
    const cleaning = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let returned = false;
    let cancelledPhase: string | undefined;
    const cleanup = vi.fn<() => Promise<void>>(async () => {
      cleaning.resolve();
      await release.promise;
    });
    const host = createHost();
    const readPhase = () => host.instances.get()[0]?.lifetime.phase;
    await installPlugin(host, {
      name: 'sample',
      async setup({ lifetime }) {
        lifetime.defer(cleanup);
        entered.resolve();
        await untilCancelled(lifetime.signal);
        cancelledPhase = readPhase();
      },
    });
    const controller = createCancellation();
    const starting = host.start(controller.signal);
    const outcome = starting.catch((error: unknown) => error);
    void starting.then(
      () => {
        returned = true;
      },
      () => {
        returned = true;
      },
    );
    await entered.promise;
    expect(readPhase()).toBe('active');
    controller.abort();
    await cleaning.promise;
    expect(cancelledPhase).toBe('sealed');
    expect(returned).toBe(false);
    expect(host.status).toBe('starting');
    release.resolve();
    const failure = await outcome;
    expect(failure).toMatchObject({
      code: 'TRANSITION_FAILED',
      details: { outcome: 'restored', phase: 'prepare' },
    });
    expect(isRestoredCancellation(controller.signal, failure)).toBe(true);
    expect(cleanup).toHaveBeenCalledOnce();
    expect(host.status).toBe('stopped');
    expect(host.stateRevision).toBe(1);
    expect(host.instances.get()).toEqual([]);
  });

  it('reconstructs the previous execution after a replacement is cancelled', async () => {
    const value = service<number>('cancellation/value');
    const events: string[] = [];
    let generation = 0;
    const original = definePlugin({
      name: 'sample',
      provides: { value },
      setup({ lifetime }) {
        const current = ++generation;
        events.push(`setup:${current}`);
        lifetime.defer(() => {
          events.push(`release:${current}`);
        });
        return { value: current };
      },
    });
    const entered = Promise.withResolvers<void>();
    const replacement = definePlugin({
      name: 'replacement',
      provides: { value },
      async setup({ lifetime }) {
        lifetime.defer(() => {
          events.push('release:candidate');
        });
        entered.resolve();
        await untilCancelled(lifetime.signal);
        return { value: 99 };
      },
    });
    await using host = createHost();
    const initial = host.change();
    initial.install('sample', { plugin: original });
    await host.apply(await host.plan(initial));
    await host.start();
    const revision = host.stateRevision;
    const change = host.change();
    change.replace(host.installation('sample')!, { plugin: replacement });
    const controller = createCancellation();
    const plan = await host.plan(change);
    const applying = host.apply(plan, controller.signal);
    const outcome = applying.catch((error: unknown) => error);
    await entered.promise;
    controller.abort();
    const failure = await outcome;
    expect(failure).toMatchObject({
      code: 'TRANSITION_FAILED',
      details: { outcome: 'restored', phase: 'prepare' },
    });
    expect(isRestoredCancellation(controller.signal, failure)).toBe(true);
    expect(events).toEqual(['setup:1', 'release:1', 'release:candidate', 'setup:2']);
    expect(await host.use(value, (current) => current)).toBe(2);
    expect(host.status).toBe('running');
    expect(host.stateRevision).toBe(revision + 1);
    await expect(host.apply(plan)).rejects.toMatchObject({ code: 'PLAN_CONSUMED' });
  });

  it('retains a prepared provider until its cancelled consumer finishes cleanup', async () => {
    const value = service<number>('cancellation/provider');
    const entered = Promise.withResolvers<void>();
    const cleaning = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const cleanup: string[] = [];
    const host = createHost();
    const initial = host.change();
    stagePlugin(initial, {
      name: 'provider',
      provides: { value },
      setup({ lifetime }) {
        lifetime.defer(() => {
          cleanup.push('provider');
        });
        return { value: 1 };
      },
    });
    stagePlugin(initial, {
      name: 'consumer',
      requires: { value },
      async setup({ lifetime }) {
        lifetime.defer(async () => {
          cleaning.resolve();
          await release.promise;
          cleanup.push('consumer');
        });
        entered.resolve();
        await untilCancelled(lifetime.signal);
      },
    });
    await host.apply(await host.plan(initial));
    const controller = createCancellation();
    const outcome = host.start(controller.signal).catch((error: unknown) => error);
    await entered.promise;
    controller.abort();
    await cleaning.promise;
    expect(cleanup).toEqual([]);
    release.resolve();
    expect(await outcome).toMatchObject({ code: 'TRANSITION_FAILED' });
    expect(cleanup).toEqual(['consumer', 'provider']);
  });

  it('quarantines non-cooperative setup without forgetting its retained obligations', async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const armed = Promise.withResolvers<() => void>();
    const cleanup = vi.fn<() => void>();
    const host = createHost({
      shutdownDeadline(expire) {
        armed.resolve(expire);
        return { [Symbol.dispose]() {} };
      },
      onError() {},
    });
    await installPlugin(host, {
      name: 'sample',
      async setup({ lifetime }) {
        lifetime.defer(cleanup);
        entered.resolve();
        await release.promise;
      },
    });
    const controller = createCancellation();
    const outcome = host.start(controller.signal).catch((error: unknown) => error);
    await entered.promise;
    controller.abort();
    try {
      const expire = await armed.promise;
      expire();
      const failure = await outcome;
      expect(failure).toMatchObject({
        code: 'HOST_QUARANTINED',
        details: { outcome: 'quarantined' },
      });
      expect(isRestoredCancellation(controller.signal, failure)).toBe(false);
      expect(host.status).toBe('quarantined');
      expect(host.instances.get()).toHaveLength(1);
      expect(cleanup).not.toHaveBeenCalled();
      const revision = host.stateRevision;
      const drained = whenQuarantineRetains(host, []);
      release.resolve();
      await drained;
      expect(cleanup).toHaveBeenCalledOnce();
      expect(host.instances.get()).toEqual([]);
      expect(host.status).toBe('quarantined');
      expect(host.stateRevision).toBe(revision);
    } finally {
      release.resolve();
    }
  });

  it('keeps a committed outcome when a publication observer cancels the caller', async () => {
    const controller = createCancellation();
    await using host = createHost();
    await installPlugin(host, { name: 'sample', setup() {} });
    const subscription = host.diagnostics.subscribe(() => {
      if (host.status === 'running') controller.abort();
    });
    await host.start(controller.signal);
    expect(controller.signal.aborted).toBe(true);
    expect(host.status).toBe('running');
    expect(host.installation('sample')?.status).toBe('running');
    subscription[Symbol.dispose]();
  });
});

describe('execution restoration deadlines', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const restorationTimeoutMilliseconds = 10;
  const shutdownTimeoutMilliseconds = 5;
  const value = service<number>('restoration-deadline/value');

  async function cancelReplacement() {
    const candidateEntered = Promise.withResolvers<void>();
    const restorationEntered = Promise.withResolvers<CancellationSignal>();
    const releaseRestoration = Promise.withResolvers<void>();
    const restorationCleaned = Promise.withResolvers<void>();
    const cleanup = vi.fn<() => void>(() => restorationCleaned.resolve());
    let generation = 0;
    const original = definePlugin({
      name: 'original',
      provides: { value },
      async setup({ lifetime }) {
        generation += 1;
        if (generation > 1) {
          lifetime.defer(cleanup);
          restorationEntered.resolve(lifetime.signal);
          await releaseRestoration.promise;
        }
        return { value: generation };
      },
    });
    const host = createHost({
      restorationDeadline: afterMilliseconds(restorationTimeoutMilliseconds),
      shutdownDeadline: afterMilliseconds(shutdownTimeoutMilliseconds),
      onError() {},
    });
    const initial = host.change();
    initial.install('sample', { plugin: original });
    await host.apply(await host.plan(initial));
    const controller = createCancellation();
    let outcome: Promise<unknown> | undefined;
    onTestFinished(async () => {
      controller.abort();
      releaseRestoration.resolve();
      await outcome;
      if (host.status === 'running') await host.stop();
    });
    await host.start();
    const change = host.change();
    change.replace(host.installation('sample')!, {
      plugin: definePlugin({
        name: 'replacement',
        provides: { value },
        async setup({ lifetime }) {
          candidateEntered.resolve();
          await untilCancelled(lifetime.signal);
          return { value: 99 };
        },
      }),
    });
    outcome = host
      .apply(await host.plan(change), controller.signal)
      .catch((error: unknown) => error);
    await candidateEntered.promise;
    controller.abort();
    const restorationSignal = await restorationEntered.promise;
    expect(controller.signal.aborted).toBe(true);
    expect(restorationSignal.aborted).toBe(false);

    return {
      host,
      controller,
      outcome,
      restorationSignal,
      releaseRestoration,
      restorationCleaned,
      cleanup,
    };
  }

  it('restores with an independent signal and closes the budget before publishing healthy execution', async () => {
    const { host, outcome, restorationSignal, releaseRestoration } = await cancelReplacement();
    await vi.advanceTimersByTimeAsync(restorationTimeoutMilliseconds / 2);
    releaseRestoration.resolve();
    expect(await outcome).toMatchObject({
      code: 'TRANSITION_FAILED',
      details: { outcome: 'restored', phase: 'prepare' },
    });
    expect(await host.use(value, (current) => current)).toBe(2);

    await vi.advanceTimersByTimeAsync(restorationTimeoutMilliseconds * 2);
    expect(restorationSignal.aborted).toBe(false);
    expect(host.status).toBe('running');
  });

  it('quarantines an expired restoration and retains its actual work until late settlement', async () => {
    const {
      host,
      controller,
      outcome,
      restorationSignal,
      releaseRestoration,
      restorationCleaned,
      cleanup,
    } = await cancelReplacement();
    await vi.advanceTimersByTimeAsync(restorationTimeoutMilliseconds);
    expect(restorationSignal.aborted).toBe(true);
    expect(restorationSignal.reason).toBeInstanceOf(Error);
    expect(restorationSignal.reason).toMatchObject({ name: 'TimeoutError' });
    expect(cleanup).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(shutdownTimeoutMilliseconds);
    const failure = await outcome;
    expect(failure).toMatchObject({
      code: 'HOST_QUARANTINED',
      details: { outcome: 'quarantined', phase: 'restore' },
      cause: {
        errors: [controller.signal.reason, restorationSignal.reason, { code: 'SHUTDOWN_TIMEOUT' }],
      },
    });
    expect(isRestoredCancellation(controller.signal, failure)).toBe(false);
    expect(host.status).toBe('quarantined');
    expect(host.instances.get()).toHaveLength(1);
    expect(cleanup).not.toHaveBeenCalled();
    const revision = host.stateRevision;

    releaseRestoration.resolve();
    await restorationCleaned.promise;
    await vi.advanceTimersByTimeAsync(0);
    expect(host.instances.get()).toEqual([]);
    expect(cleanup).toHaveBeenCalledOnce();
    expect(host.status).toBe('quarantined');
    expect(host.stateRevision).toBe(revision);
  });

  it.each(['schedule', 'disarm', 'expiry'] as const)(
    'reports a restoration that fails through its deadline (%s)',
    async (stage) => {
      const candidateFailure = new Error('candidate failed');
      const deadlineFailure = new Error('deadline failed');
      const releaseFailure = new Error('resource cannot close');
      let starts = 0;
      const host = createHost({
        restorationDeadline(expire) {
          if (stage === 'schedule') throw deadlineFailure;
          if (stage === 'expiry') setTimeout(expire, restorationTimeoutMilliseconds);
          return {
            [Symbol.dispose]() {
              if (stage === 'disarm') throw deadlineFailure;
            },
          };
        },
      });
      await installPlugin(host, {
        name: 'sample',
        setup({ lifetime }) {
          if (++starts === 1 || stage !== 'expiry') return undefined;
          const resource = lifetime.defer(() => {
            throw releaseFailure;
          });
          // The failed release can quarantine the Host before the command hears of the timeout.
          return new Promise<void>((resolve) => {
            lifetime.signal.onAbort(() => {
              void resource[Symbol.asyncDispose]().then(resolve, () => resolve());
            });
          });
        },
      });
      await host.start();
      const change = host.change();
      change.replace(host.installation('sample')!, {
        plugin: definePlugin({
          name: 'replacement',
          setup() {
            throw candidateFailure;
          },
        }),
      });
      const applying = host.apply(await host.plan(change)).catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(restorationTimeoutMilliseconds);
      expect(await applying).toMatchObject({
        code: 'HOST_QUARANTINED',
        details: { phase: 'restore' },
        cause: {
          errors:
            stage === 'expiry'
              ? [candidateFailure, { name: 'TimeoutError' }, releaseFailure]
              : [candidateFailure, deadlineFailure],
        },
      });
    },
  );

  it('does not apply the restoration budget to ordinary startup', async () => {
    const entered = Promise.withResolvers<CancellationSignal>();
    const release = Promise.withResolvers<void>();
    const host = createHost({
      restorationDeadline: afterMilliseconds(restorationTimeoutMilliseconds),
    });
    await installPlugin(host, {
      name: 'sample',
      async setup({ lifetime }) {
        entered.resolve(lifetime.signal);
        await release.promise;
      },
    });
    let settled = false;
    const starting = host.start().then(
      (result) => {
        settled = true;
        return { result };
      },
      (error: unknown) => {
        settled = true;
        return { error };
      },
    );
    try {
      const signal = await entered.promise;
      await vi.advanceTimersByTimeAsync(restorationTimeoutMilliseconds * 2);
      expect(settled).toBe(false);
      expect(signal.aborted).toBe(false);
      expect(host.status).toBe('starting');
      release.resolve();
      expect(await starting).toMatchObject({ result: { affectedInstallations: ['sample'] } });
      expect(host.status).toBe('running');
    } finally {
      release.resolve();
      await starting;
      if (host.status === 'running') await host.stop();
    }
  });
});
