import { describe, expect, it, vi } from 'vitest';
import { Lifetime } from '../src/lifetime/lifetime';
import type { Cleanup } from '../src/lifetime/obligations';
import { RecordedFailure, type ErrorSnapshot } from '../src/errors/recorded-failure';

function fixture() {
  const releaseFailed = vi.fn<(reason: unknown) => ErrorSnapshot>((reason) =>
    RecordedFailure.capture(reason),
  );
  const owner = new Lifetime({ label: 'synchronous-cleanup-owner', report() {}, releaseFailed });
  return { owner, releaseFailed };
}

function disposalFailure(handle: Disposable): unknown {
  try {
    handle[Symbol.dispose]();
  } catch (error) {
    return error;
  }
  throw new Error('Expected synchronous disposal to fail');
}

it.each(['early disposal', 'shutdown'] as const)(
  'releases one synchronous cleanup through %s',
  async (trigger) => {
    const { owner } = fixture();
    const release = vi.fn<() => void>();
    const handle = owner.registerSynchronousCleanup(() => release);
    expect(owner.snapshot().cleanups).toBe(1);
    expect(() => owner.use(handle)).toThrow('Owned control handles cannot be adopted');
    if (trigger === 'early disposal') {
      handle[Symbol.dispose]();
    }
    expect(release).toHaveBeenCalledTimes(trigger === 'early disposal' ? 1 : 0);
    expect(owner.snapshot().cleanups).toBe(trigger === 'early disposal' ? 0 : 1);
    await owner.stop();
    handle[Symbol.dispose]();
    expect(release).toHaveBeenCalledOnce();
    expect(owner.snapshot()).toMatchObject({ phase: 'disposed', cleanups: 0 });
  },
);

describe.each(['early disposal', 'shutdown'] as const)('failure during %s', (trigger) => {
  it.each(['Error', 'undefined'] as const)(
    "retains a synchronous cleanup's failed %s outcome for every caller",
    async (kind) => {
      const { owner, releaseFailed } = fixture();
      const failure = kind === 'undefined' ? undefined : new Error('synchronous cleanup failed');
      const release = vi.fn<Cleanup>(() => {
        throw failure;
      });
      const handle = owner.registerSynchronousCleanup(() => release);
      if (trigger === 'shutdown') await owner.stop().catch(() => undefined);
      expect(disposalFailure(handle)).toBe(failure);
      expect(disposalFailure(handle)).toBe(failure);
      expect(release).toHaveBeenCalledOnce();
      expect(owner.snapshot()).toMatchObject({ cleanups: 1, unresolved: [{ kind: 'cleanup' }] });
      await expect(owner.stop()).rejects.toMatchObject({ errors: [failure] });
      expect(disposalFailure(handle)).toBe(failure);
      expect(release).toHaveBeenCalledOnce();
      expect(releaseFailed.mock.calls).toEqual([[failure]]);
    },
  );
});

it('rejects an asynchronous cleanup result and retains that protocol failure', async () => {
  const { owner, releaseFailed } = fixture();
  const release = vi.fn<Cleanup>(() => Promise.reject(new Error('late cleanup failure')));
  const handle = owner.registerSynchronousCleanup(() => release);
  const failure = disposalFailure(handle);
  expect(failure).toBeInstanceOf(TypeError);
  expect(failure).toMatchObject({ message: 'Synchronous cleanup must not return a Promise' });
  expect(disposalFailure(handle)).toBe(failure);
  await expect(owner.stop()).rejects.toMatchObject({ errors: [failure] });
  expect(disposalFailure(handle)).toBe(failure);
  expect(release).toHaveBeenCalledOnce();
  expect(releaseFailed).toHaveBeenCalledExactlyOnceWith(failure);
});

it('rejects a closed owner before acquiring any retained reference', async () => {
  const { owner } = fixture();
  const acquire = vi.fn<() => Cleanup>(() => () => undefined);
  await owner.stop();
  expect(() => owner.registerSynchronousCleanup(acquire)).toThrow('closed to new work');
  expect(acquire).not.toHaveBeenCalled();
});
