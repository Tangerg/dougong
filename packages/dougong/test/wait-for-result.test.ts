import { cancelledSignal } from '../../../shared/test-support/cancellation';
import { type CancellationSignal, createCancellation } from '../src/index';
import { setImmediate } from 'node:timers/promises';
import { describe, expect, it, vi } from 'vitest';
import { decoratedReceipt } from '../../../shared/test-support/decorated-receipt';
import { expectCollected } from '../../../shared/test-support/garbage';
import { waitForResult } from '../src/advanced';

describe('waiting for an external result', () => {
  it('rejects a foreign signal before subscribing to it or starting external work', async () => {
    const start = vi.fn<() => void>();
    const read = vi.fn<() => never>(() => {
      throw new Error('foreign signal read');
    });
    const signal = new Proxy(createCancellation().signal, { get: read });
    expect(() => waitForResult(signal, start)).toThrow(TypeError);
    expect(read).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });

  it.each(['fulfilled', 'rejected', 'thrown'] as const)(
    'returns a %s outcome unchanged and removes only its own listener',
    async (outcome) => {
      const controller = createCancellation();
      const unrelated = vi.fn<(reason: unknown) => void>();
      controller.signal.onAbort(unrelated);
      const failure = new Error('operation failed');
      let child!: CancellationSignal;
      const result = waitForResult(controller.signal, (signal) => {
        child = signal;
        if (outcome === 'thrown') throw failure;
        if (outcome === 'rejected') return Promise.reject(failure);
        return decoratedReceipt(Promise.resolve('complete'), 'submitted');
      });
      const expected = outcome === 'fulfilled' ? { value: 'complete' } : { error: failure };
      const settle = () =>
        result.then(
          (value) => ({ value }),
          (error: unknown) => ({ error }),
        );

      expect(await settle()).toEqual(expected);
      controller.abort();
      expect(unrelated).toHaveBeenCalledOnce();
      expect(child.aborted).toBe(false);
      expect(await settle()).toEqual(expected);
    },
  );

  it('does not start work or register a listener when the caller has already cancelled', async () => {
    const signal = cancelledSignal();
    const start = vi.fn<() => Promise<string>>(() => Promise.resolve('unused'));
    await expect(waitForResult(signal, start)).rejects.toBe(signal.reason);
    expect(start).not.toHaveBeenCalled();
  });

  it("rejects with the caller's reason even if an earlier listener returns false", async () => {
    const controller = createCancellation();
    controller.signal.onAbort(() => false);
    const operation = Promise.withResolvers<number>();
    const start = vi.fn<(child: CancellationSignal) => Promise<number>>(() => operation.promise);
    const result = waitForResult(controller.signal, start);
    expect(start).toHaveBeenCalledOnce();
    const child = start.mock.calls[0]![0];
    expect(child).not.toBe(controller.signal);
    controller.abort('cancelled');
    expect(child.aborted).toBe(true);
    expect(child.reason).toMatchObject({ name: 'AbortError' });
    operation.resolve(42);
    await expect(result).rejects.toBe('cancelled');
  });

  it.each(['throws', 'returns'] as const)(
    'keeps cancellation when start aborts the caller and then %s',
    async (completion) => {
      const controller = createCancellation();
      const reason = new Error('retired inside start');
      const result = waitForResult(controller.signal, () => {
        controller.abort(reason);
        if (completion === 'throws') throw new Error('late failure');
        return Promise.resolve('late success');
      });
      await expect(result).rejects.toBe(reason);
    },
  );

  it('settles cancellation once when the operation fulfills in the next microtask', async () => {
    const controller = createCancellation();
    const reason = new Error('retired before completion');
    const started = Promise.withResolvers<void>();
    const operation = Promise.withResolvers<string>();
    const result = waitForResult(controller.signal, () => {
      started.resolve();
      return operation.promise;
    });
    const fulfilled = vi.fn<(value: string) => void>();
    const rejected = vi.fn<(error: unknown) => void>();
    const observed = result.then(fulfilled, rejected);
    await started.promise;

    queueMicrotask(() => controller.abort(reason));
    queueMicrotask(() => operation.resolve('late success'));
    await observed;
    await setImmediate();

    expect(fulfilled).not.toHaveBeenCalled();
    expect(rejected).toHaveBeenCalledExactlyOnceWith(reason);
  });

  it('observes a late rejection after the caller has stopped waiting', async () => {
    const controller = createCancellation();
    const reason = new Error('retired');
    const operation = Promise.withResolvers<never>();
    const unhandled = vi.fn<(reason: unknown, promise: Promise<unknown>) => void>();
    process.on('unhandledRejection', unhandled);

    try {
      const result = waitForResult(controller.signal, () => operation.promise);
      controller.abort(reason);
      await expect(result).rejects.toBe(reason);

      operation.reject(new Error('late operation failure'));
      await setImmediate();

      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.removeListener('unhandledRejection', unhandled);
    }
  });
});

it('detaches a cancelled waiter while its external operation remains pending', async () => {
  const operation = Promise.withResolvers<never>();
  const references = await abandonPendingWait(operation.promise);

  try {
    await expectCollected(references);
  } finally {
    operation.reject(new Error('late failure remains observed'));
    await setImmediate();
  }
});

async function abandonPendingWait(operation: Promise<never>) {
  const controller = createCancellation();
  const reason = { request: 'retired' };
  let child!: WeakRef<CancellationSignal>;
  const start = (signal: CancellationSignal) => {
    child = new WeakRef(signal);
    return operation;
  };
  const result = waitForResult(controller.signal, start);
  await setImmediate();
  controller.abort(reason);
  await result.catch(() => undefined);
  return {
    child,
    signal: new WeakRef(controller.signal),
    reason: new WeakRef(reason),
    result: new WeakRef(result),
    start: new WeakRef(start),
  };
}

it('releases a completed operation while its caller remains live', async () => {
  const controller = createCancellation();
  async function complete() {
    let child!: WeakRef<CancellationSignal>;
    const result = waitForResult(controller.signal, (signal) => {
      child = new WeakRef(signal);
      return 42;
    });
    expect(await result).toBe(42);
    return { child, result: new WeakRef(result) };
  }
  await expectCollected(await complete());
  expect(controller.signal.aborted).toBe(false);
});
