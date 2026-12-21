import { setImmediate } from 'node:timers/promises';
import { cancelledSignal } from '../../../shared/test-support/cancellation';
import { expect, it, vi } from 'vitest';
import { decoratedReceipt } from '../../../shared/test-support/decorated-receipt';
import {
  createCancellation,
  createHost,
  type CancellationSignal,
  type Host,
  type LifetimeContext,
} from '../src/index';
import { installPlugin } from '../../../shared/test-support/plugins';

it('publishes setup and finishes shutdown only after the underlying SDK work settles', async () => {
  const opening = Promise.withResolvers<void>();
  const closing = Promise.withResolvers<void>();
  await using host = createHost();
  await installPlugin(host, {
    name: 'sdk',
    setup({ lifetime }) {
      lifetime.defer(() => decoratedReceipt(closing.promise, undefined));
      return decoratedReceipt(opening.promise, undefined);
    },
  });
  const starting = host.start();
  await setImmediate();
  const openingStatus = host.status;
  opening.resolve();
  await starting;
  const stopping = host.stop();
  await setImmediate();
  const closingStatus = host.status;
  closing.resolve();
  await stopping;
  expect([openingStatus, closingStatus]).toEqual(['starting', 'stopping']);
});

async function startedLifetime(report: (error: unknown) => void = () => undefined) {
  let lifetime!: LifetimeContext;
  const host: Host = createHost({ onError: report });
  await installPlugin(
    host,
    {
      name: 'owned-work.runner',
      setup(context) {
        lifetime = context.lifetime;
      },
    },
    'runner',
  );
  await host.start();
  return { host, lifetime };
}

function untilAborted(observe: (signal: CancellationSignal) => void) {
  return (signal: CancellationSignal) =>
    new Promise<void>((_, reject) => {
      observe(signal);
      signal.onAbort(() => reject(signal.reason));
    });
}

it('runs owned work whose failure belongs to the caller, not the Host reporter', async () => {
  const report = vi.fn<(error: unknown) => void>();
  const failure = new Error('owned work failed');
  const { host, lifetime } = await startedLifetime(report);
  await expect(lifetime.run(() => Promise.reject(failure))).rejects.toBe(failure);
  await expect(lifetime.run(() => 42)).resolves.toEqual(42);

  const entered = Promise.withResolvers<CancellationSignal>();
  const pending = lifetime.run(untilAborted(entered.resolve));
  const observed = await entered.promise;
  await host.stop();
  expect(observed.aborted).toBe(true);
  await expect(pending).rejects.toBe(observed.reason);
  expect(report).not.toHaveBeenCalled();
});

it('cancels only the work whose caller signal aborts', async () => {
  const { host, lifetime } = await startedLifetime();
  const caller = createCancellation();
  caller.signal.onAbort(() => false);
  const entered = Promise.withResolvers<CancellationSignal>();
  const pending = lifetime.run(untilAborted(entered.resolve), caller.signal);
  const observed = await entered.promise;
  const reason = new Error('caller no longer needs the result');
  caller.abort(reason);
  expect(observed.reason).toBe(reason);
  await expect(pending).rejects.toBe(reason);
  expect(lifetime.signal.aborted).toBe(false);
  await expect(lifetime.run(() => 'still open')).resolves.toEqual('still open');
  await host.stop();
});

it('rejects instead of starting work for an aborted caller or a closed owner', async () => {
  const { host, lifetime } = await startedLifetime();
  const task = vi.fn<() => void>();
  const reason = new Error('already cancelled');
  await expect(lifetime.run(task, AbortSignal.abort(reason) as never)).rejects.toThrow(TypeError);
  await expect(lifetime.run(task, cancelledSignal(reason))).rejects.toBe(reason);
  await expect(lifetime.run(task, new AbortController().signal as never)).rejects.toThrow(
    TypeError,
  );
  await host.stop();
  await expect(lifetime.run(task)).rejects.toMatchObject({ code: 'LIFETIME_DISPOSED' });
  expect(task).not.toHaveBeenCalled();
});
