import { setImmediate } from 'node:timers/promises';
import { describe, expect, it, vi } from 'vitest';
import { runningPlugin } from '../../../shared/test-support/hosts';

const pause = () => setImmediate();

describe('disposal', () => {
  it('aborts, waits for work and children, and then releases in reverse order', async () => {
    const { host, context } = await runningPlugin();
    const { lifetime } = context;
    const steps: string[] = [];
    const [first, second] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    lifetime.defer(() => steps.push('first cleanup'));
    lifetime.defer(async () => {
      steps.push('second cleanup');
      await pause();
      steps.push('its end');
    });
    const child = lifetime.child('child');
    child.defer(() => steps.push('child cleanup'));
    void lifetime.track(async (signal) => {
      signal.addEventListener('abort', () => steps.push('abort'));
      await first.promise;
      steps.push('first work');
    });
    void lifetime.track(async () => {
      await second.promise;
      steps.push('second work');
    });

    const stopping = host.stop();
    await pause();
    first.resolve();
    await pause();
    expect(steps).toEqual(['abort', 'child cleanup', 'first work']);
    second.resolve();
    await stopping;
    expect(steps.slice(3)).toEqual(['second work', 'second cleanup', 'its end', 'first cleanup']);
  });

  it('closes a child alone and then lets it go', async () => {
    const { host, context } = await runningPlugin();
    const child = context.lifetime.child('window');
    const grandchild = child.child('tab');
    const cleanup = vi.fn<() => void>();
    grandchild.defer(cleanup);

    const disposal = child.dispose();
    expect(child.dispose()).toBe(disposal);
    expect(grandchild.signal.aborted).toBe(true);
    await disposal;
    expect(cleanup).toHaveBeenCalledOnce();
    expect(context.lifetime.signal.aborted).toBe(false);
    expect(host.inspect()).toMatchObject([{ lifetime: { phase: 'active', children: [] } }]);
  });

  it('can be asked for by what it stops', async () => {
    const { context } = await runningPlugin();
    const child = context.lifetime.child('child');
    let again: Promise<void> | undefined;
    child.signal.addEventListener('abort', () => (again = child.dispose()));
    const { disposal } = child.track(() => ({ disposal: child.dispose() }));
    await disposal;
    expect(again).toBe(disposal);
  });

  it('takes over what is acquired while it ends, and nothing after that', async () => {
    const { context } = await runningPlugin();
    const child = context.lifetime.child('connection');
    const connected = Promise.withResolvers<() => void>();
    const work = child.track(async () => child.defer(await connected.promise));
    const disposal = child.dispose();

    expect(() => child.child('late')).toThrow(
      expect.objectContaining({ code: 'LIFETIME_DISPOSED' }),
    );
    for (const begin of [child.track, child.spawn])
      expect(() => begin(() => {})).toThrow("Lifetime 'connection' is closed");

    const goodbyeSent = Promise.withResolvers<void>();
    const goodbye = vi.fn(() => goodbyeSent.promise);
    const close = vi.fn(() => child.defer(goodbye));
    connected.resolve(close);
    await pause();
    const late = goodbyeSent.promise.then(() => child.defer(close));
    goodbyeSent.resolve();
    await expect(late).rejects.toMatchObject({ code: 'LIFETIME_DISPOSED' });
    await Promise.all([work, disposal]);
    expect(close).toHaveBeenCalledOnce();
    expect(goodbye).toHaveBeenCalledOnce();
  });

  it('attempts every cleanup and keeps what a failed child may still use', async () => {
    const { host, context } = await runningPlugin();
    const parent = context.lifetime.child('parent');
    const child = parent.child('child');
    const parentCleanup = vi.fn<() => void>();
    const childCleanup = vi.fn<() => void>();
    const errors = [new Error('second'), new Error('first')];
    parent.defer(parentCleanup);
    child.defer(childCleanup);
    child.defer(() => Promise.reject(errors[1]));
    child.defer(() => {
      throw errors[0];
    });

    const failure = await child.dispose().catch((error: unknown) => error);
    expect(failure).toMatchObject({ errors });
    expect(childCleanup).toHaveBeenCalledOnce();
    expect(() => child.defer(childCleanup)).toThrow("Lifetime 'child' is closed");
    expect(host.diagnostics.get().status).toBe('running');
    await expect(parent.dispose()).rejects.toBe(failure);
    expect(parentCleanup).not.toHaveBeenCalled();
    expect(host.inspect()).toMatchObject([
      {
        lifetime: {
          phase: 'active',
          children: [
            {
              label: 'parent',
              phase: 'quarantined',
              cleanups: 1,
              children: [{ label: 'child', phase: 'quarantined', error: failure }],
            },
          ],
        },
      },
    ]);
    await expect(host.stop()).rejects.toMatchObject({ code: 'HOST_QUARANTINED', cause: failure });
  });
});

it('gives a Plugin no way to end its own Instance', async () => {
  const { context } = await runningPlugin();
  expect(context.lifetime).not.toHaveProperty('dispose');
  expect(context.lifetime.child('window')).toHaveProperty('dispose');
});

describe('work', () => {
  it('returns its result and its failure to the caller of track only', async () => {
    const onError = vi.fn<() => void>();
    const { context } = await runningPlugin({ onError });
    const { lifetime } = context;
    const failure = new Error('work');
    expect(lifetime.track(() => 42)).toBe(42);
    await expect(lifetime.track(() => Promise.resolve(42))).resolves.toBe(42);
    await expect(lifetime.track(() => Promise.reject(failure))).rejects.toBe(failure);
    expect(() =>
      lifetime.track(() => {
        throw failure;
      }),
    ).toThrow(failure);
    expect(onError).not.toHaveBeenCalled();
  });

  it('runs a task in the background and reports its failure', async () => {
    const onError = vi.fn<() => void>();
    const { context } = await runningPlugin({ onError });
    const failure = new Error('task');
    const task = vi.fn(() => Promise.reject(failure));
    context.lifetime.spawn(task);
    expect(task).not.toHaveBeenCalled();
    await pause();
    expect(onError).toHaveBeenCalledExactlyOnceWith({ installation: 'subject', error: failure });
  });

  it('stops a task with its own signal and joins it', async () => {
    const onError = vi.fn<() => void>();
    const { context } = await runningPlugin({ onError });
    const { lifetime } = context;
    const ended = vi.fn<() => void>();
    const waiting = (signal: AbortSignal) =>
      new Promise((_, reject) => {
        signal.addEventListener('abort', () => {
          ended();
          reject(signal.reason);
        });
      });
    const stop = lifetime.spawn(waiting);
    lifetime.spawn(waiting);
    await pause();
    await stop();
    expect(ended).toHaveBeenCalledOnce();

    const notStarted = vi.fn<() => void>();
    await lifetime.spawn(notStarted)();
    expect(notStarted).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it('reports a failure that hides behind a cancellation', async () => {
    const onError = vi.fn<() => void>();
    const { host, context } = await runningPlugin({ onError });
    const failure = new Error('while stopping');
    context.lifetime.spawn(async (signal) => {
      await new Promise((resolve) => signal.addEventListener('abort', resolve));
      throw failure;
    });
    await pause();
    await host.stop();
    expect(onError).toHaveBeenCalledExactlyOnceWith({ installation: 'subject', error: failure });
  });
});
