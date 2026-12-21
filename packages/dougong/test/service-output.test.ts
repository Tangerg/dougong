import { expect, it, vi } from 'vitest';
import { service } from 'dougong/contracts';
import { installPlugin } from '../../../shared/test-support/plugins';
import { createCancellation, createHost, isRestoredCancellation } from '../src/index';

const value = service<number>('provider/value');

it('publishes present undefined values without confusing aliases and Service IDs', async () => {
  const left = service<number>('right');
  const right = service<undefined>('left');
  const readRight = vi.fn<() => undefined>(() => undefined);
  await using host = createHost();
  await installPlugin(host, {
    name: 'provider',
    provides: { left, right },
    setup: () => ({
      get right() {
        return readRight();
      },
      left: 17,
    }),
  });
  await host.start();
  expect(await host.use(left, (item) => item)).toBe(17);
  expect(await host.use(right, (item) => item)).toBeUndefined();
  expect(readRight).toHaveBeenCalledOnce();
});

it.each([
  [undefined, /invalid or unreadable/],
  [null, /invalid or unreadable/],
  [{}, /did not provide value/],
  [{ extra: 1 }, /undeclared Service 'extra'/],
  [{ value: 1, extra: 1 }, /undeclared Service 'extra'/],
] as const)('rejects malformed setup output %j', async (result, message) => {
  await using host = createHost();
  await installPlugin(host, { name: 'a', provides: { value }, setup: () => result as never });
  await expect(host.start()).rejects.toMatchObject({
    details: { outcome: 'restored' },
    cause: {
      code: 'PROVIDES_INVALID',
      message: expect.stringMatching(message),
      details: { installation: 'a' },
    },
  });
});

it('rejects a value from a declaration without provisions', async () => {
  await using host = createHost();
  await installPlugin(host, { name: 'a', setup: () => ({}) as never });
  await expect(host.start()).rejects.toMatchObject({
    details: { outcome: 'restored' },
    cause: { code: 'PROVIDES_INVALID', details: { installation: 'a' } },
  });
});

it('preserves the cause of an unreadable fulfilled setup result', async () => {
  const failure = new Error('provided values became inaccessible');
  const output = new Proxy(
    { value: 1 },
    {
      ownKeys: () => {
        throw failure;
      },
    },
  );
  await using host = createHost();
  await installPlugin(host, {
    name: 'provider',
    provides: { value },
    setup: () => Promise.resolve(output),
  });
  await expect(host.start()).rejects.toMatchObject({
    code: 'TRANSITION_FAILED',
    details: { outcome: 'restored' },
    cause: {
      code: 'PROVIDES_INVALID',
      details: { installation: 'provider' },
      cause: failure,
    },
  });
  expect(host.status).toBe('stopped');
});

it.each(['complete', 'cancelled', 'missing', 'failed'] as const)(
  'classifies cancellation during Service output capture (%s)',
  async (result) => {
    await using host = createHost();
    using caller = createCancellation();
    const reason = new Error('withdrawn');
    const independent = new Error('unreadable');
    const cleanup = vi.fn<() => void>();
    await installPlugin(host, {
      name: 'provider',
      provides: { one: service<number>('one'), two: service<number>('two') },
      setup({ lifetime }) {
        lifetime.defer(cleanup);
        const output = {
          get one() {
            caller.abort(reason);
            if (result === 'cancelled') lifetime.signal.throwIfAborted();
            if (result === 'failed') throw independent;
            return 1;
          },
          two: 2,
        };
        if (result === 'missing') Reflect.deleteProperty(output, 'two');
        return output;
      },
    });
    const failure = await host.start(caller.signal).catch((error: unknown) => error);
    const cause = {
      complete: reason,
      cancelled: reason,
      missing: { code: 'PROVIDES_INVALID', message: 'Plugin did not provide two' },
      failed: { code: 'PROVIDES_INVALID', cause: independent },
    }[result];
    expect(failure).toMatchObject({ cause, details: { outcome: 'restored' } });
    expect(isRestoredCancellation(caller.signal, failure)).toBe(cause === reason);
    expect(cleanup).toHaveBeenCalledOnce();
    expect(host.status).toBe('stopped');
  },
);
