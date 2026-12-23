import { setImmediate, setTimeout } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { isCancellationReason, waitForResult } from 'dougong';

describe('isCancellationReason', () => {
  it('recognizes the end that was asked for', async () => {
    const controller = new AbortController();
    const reason = new Error('the user left');
    const unrelated = new DOMException('Another operation ended', 'AbortError');
    expect(isCancellationReason(controller.signal, unrelated)).toBe(false);
    const waiting = setTimeout(60_000, undefined, { signal: controller.signal });
    controller.abort(reason);
    // Many APIs wrap the reason in an AbortError of their own.
    const wrapped = await waiting.catch((error: unknown) => error);
    expect(wrapped).not.toBe(reason);
    expect(isCancellationReason(controller.signal, reason)).toBe(true);
    expect(isCancellationReason(controller.signal, wrapped)).toBe(true);
    const foreign = runInNewContext(`Object.assign(new Error(), { name: 'AbortError' })`);
    expect(isCancellationReason(controller.signal, foreign)).toBe(true);
    for (const failure of [new Error('other'), undefined])
      expect(isCancellationReason(controller.signal, failure)).toBe(false);
  });
});

describe('waitForResult', () => {
  it('returns the result or the failure of the work', async () => {
    const { signal } = new AbortController();
    const failure = new Error('work');
    await expect(waitForResult(signal, () => Promise.resolve(42))).resolves.toBe(42);
    await expect(waitForResult(signal, () => Promise.reject(failure))).rejects.toBe(failure);
    await expect(
      waitForResult(signal, () => {
        throw failure;
      }),
    ).rejects.toBe(failure);
  });

  it('stops waiting on abort and passes the signal to the work', async () => {
    const controller = new AbortController();
    const work = vi.fn(() => new Promise(() => {}));
    const waiting = waitForResult(controller.signal, work);
    expect(work).toHaveBeenCalledExactlyOnceWith(controller.signal);
    controller.abort(new Error('enough'));
    await expect(waiting).rejects.toThrow('enough');
    await expect(waitForResult(controller.signal, work)).rejects.toThrow('enough');
    expect(work).toHaveBeenCalledOnce();
  });

  it('delivers the failure once when the work itself aborts and fails at once', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const controller = new AbortController();
      const waiting = waitForResult(controller.signal, (signal) => {
        controller.abort(new Error('enough'));
        signal.throwIfAborted();
      });
      await expect(waiting).rejects.toThrow('enough');
      await setImmediate();
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });
});
