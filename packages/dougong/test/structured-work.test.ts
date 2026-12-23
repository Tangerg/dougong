import { setImmediate } from 'node:timers/promises';
import { afterMilliseconds } from '../../../shared/test-support/deadline';
import type { CancellationSignal, ScheduleDeadline } from '../src/index';
import { describe, expect, it, vi } from 'vitest';
import { event, extensionPoint } from '../src/contracts/contracts';
import { Lifetime } from '../src/lifetime/lifetime';
import { Publications } from '../src/lifetime/publications';
import { EventHub } from '../src/events/event-hub';
import { ContributionRegistry } from '../src/contributions/contribution-registry';

function lifetime(
  options: { shutdownDeadline?: ScheduleDeadline; report?: (error: unknown) => void } = {},
) {
  return new Lifetime({
    label: 'test',
    report: options.report ?? (() => undefined),
    shutdownDeadline: options.shutdownDeadline,
  });
}

describe('structured work boundaries', () => {
  it('accepts symbol-only resources and releases them once in reverse order', async () => {
    const owner = lifetime();
    const trace: string[] = [];
    const context = owner.createContext();
    context.use({
      [Symbol.dispose]() {
        trace.push('first');
      },
    });
    context.use({
      async [Symbol.asyncDispose]() {
        await Promise.resolve();
        trace.push('second');
      },
    });
    context.defer(() => {
      trace.push('third');
    });
    await owner.stop();
    await owner.stop();
    expect(trace).toEqual(['third', 'second', 'first']);
    expect(owner.snapshot()).toMatchObject({ phase: 'disposed', cleanups: 0, unresolved: [] });
  });

  it('treats a null asynchronous method as absent under the standard disposal protocol', async () => {
    const owner = lifetime();
    const release = vi.fn<() => void>();
    owner.use({ [Symbol.asyncDispose]: null, [Symbol.dispose]: release });
    await owner.stop();
    expect(release).toHaveBeenCalledOnce();
  });

  it('reports an in-flight foreground generation as busy without changing it', async () => {
    const owner = lifetime();
    const pending = Promise.withResolvers<void>();
    let released = false;
    owner.defer(() => {
      released = true;
    });
    const call = owner.borrow(() => pending.promise);
    expect(owner.busy).toBe(true);
    expect(owner.phase).toBe('active');
    expect(released).toBe(false);
    pending.resolve();
    await call;
    await owner.stop();
    expect(released).toBe(true);
  });

  it('blocks a whole ownership tree without aborting or releasing borrowed resources', async () => {
    const changed = vi.fn<() => void>();
    const owner = new Lifetime({ label: 'blocked', report: () => undefined, changed });
    const child = owner.resolveOwner(owner.child('child'));
    const pending = Promise.withResolvers<void>();
    const release = vi.fn<() => void>();
    const abort = vi.fn<() => void>();
    child.defer(release);
    child.signal.onAbort(abort);
    const foreground = child.borrow(() => pending.promise);
    changed.mockClear();
    owner.block();
    expect(changed).toHaveBeenCalledOnce();
    expect(owner.snapshot()).toMatchObject({
      phase: 'sealed',
      children: [{ phase: 'sealed', foreground: 1 }],
    });
    expect(abort).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
    await expect(child.borrow(() => undefined)).rejects.toThrow('closed');
    expect(owner.busy).toBe(true);
    pending.resolve();
    await foreground;
    await owner.stop();
    expect(release).toHaveBeenCalledOnce();
  });

  it('joins all borrows and leases once even when a holder releases twice', async () => {
    const owner = lifetime();
    const released = vi.fn<() => void>();
    owner.defer(released);
    const pending = Promise.withResolvers<void>();
    const borrow = owner.borrow(() => pending.promise);
    const first = owner.tryLease({ entry: 'first', value: 1 })!;
    const last = owner.tryLease({ entry: 'last', value: 2 })!;
    const stopping = owner.stop();
    expect(owner.tryLease({ entry: 'late', value: 3 })).toBeUndefined();
    expect(owner.snapshot().foreground).toBe(3);
    await setImmediate();
    first[Symbol.dispose]();
    first[Symbol.dispose]();
    pending.resolve();
    await borrow;
    await setImmediate();
    expect(owner.snapshot().foreground).toBe(1);
    expect(released).not.toHaveBeenCalled();
    last[Symbol.dispose]();
    await stopping;
    expect(owner.busy).toBe(false);
    expect(released).toHaveBeenCalledOnce();
  });

  it('returns the original operation and joins it before releasing later resources', async () => {
    const report = vi.fn<(error: unknown) => void>();
    const child = lifetime({ report }).child('io');
    const pending = Promise.withResolvers<void>();
    const original = Object.assign(pending.promise, { retry: () => 'same-command' });
    const returned = child.track((signal) => {
      expect(signal).toBe(child.signal);
      return original;
    });
    expect(returned).toBe(original);
    expect(returned.retry()).toBe('same-command');
    const release = vi.fn<() => void>();
    child.defer(release);
    const closing = child[Symbol.asyncDispose]();
    expect(child.signal.aborted).toBe(true);
    await Promise.resolve();
    expect(release).not.toHaveBeenCalled();
    const failure = new Error('operation failed');
    pending.reject(failure);
    await expect(returned).rejects.toBe(failure);
    await closing;
    expect(release).toHaveBeenCalledOnce();
    expect(report).not.toHaveBeenCalled();
  });

  it.each(['track', 'borrow'] as const)(
    'waits for the original Promise state during %s',
    async (operation) => {
      const scope = lifetime();
      const pending = Promise.withResolvers<void>();
      const intercepted = vi.fn<() => void>();
      // oxlint-disable-next-line unicorn/no-thenable -- An SDK can decorate its native Promise receipt.
      Object.defineProperty(pending.promise, 'then', {
        value(finish: () => void) {
          intercepted();
          finish();
        },
      });
      const start = () => pending.promise;
      const result = operation === 'track' ? scope.track(start) : scope.borrow(start);
      const release = vi.fn<() => void>();
      scope.defer(release);
      const closing = scope.stop();
      await setImmediate();
      expect(release).not.toHaveBeenCalled();
      pending.resolve();
      await result;
      await closing;
      expect(intercepted).not.toHaveBeenCalled();
      expect(release).toHaveBeenCalledOnce();
    },
  );

  it('releases failed admission and accepts a structural receipt through Promise.resolve', async () => {
    const scope = lifetime();
    const pending = Promise.withResolvers<number>();
    // oxlint-disable-next-line unicorn/no-thenable -- Exercise admission of a structural SDK receipt.
    const structural = { then: pending.promise.then.bind(pending.promise) };
    expect(() => scope.track(() => structural as Promise<number>)).toThrow(TypeError);
    expect(scope.snapshot().tasks).toBe(0);
    const result = scope.track(() => Promise.resolve(structural));
    pending.resolve(3);
    await expect(result).resolves.toBe(3);
    await scope.stop();
  });

  it('rejects forged and unrelated lifetime ownership', async () => {
    const owner = lifetime();
    const other = lifetime();
    const publications = new Publications();
    const events = new EventHub().scope(owner, publications);
    const notice = event<void>('foreign');
    expect(() => events.on(notice, () => undefined, other.createContext())).toThrow(
      'current scope tree',
    );
    expect(() => events.on(notice, () => undefined, {} as never)).toThrow('current scope tree');
    const point = extensionPoint<number>('scoped');
    const registry = new ContributionRegistry(() => undefined);
    const contributions = registry.scope(owner, publications, 'plugin');
    const nested = owner.child('parent').child('leaf');
    const foreign = other.child('parent').child('leaf');
    expect(() => contributions.add(point, 'foreign', 1, foreign)).toThrow('current scope tree');
    contributions.add(point, 'nested', 1, nested);
    events.on(notice, () => undefined, owner.createContext());
    await nested[Symbol.asyncDispose]();
    expect(() => events.on(notice, () => undefined, nested)).toThrow('current scope tree');
    expect(() => contributions.add(point, 'retired', 2, nested)).toThrow('current scope tree');
    await owner.stop();
    await other.stop();
  });

  it('borrows a contribution owner for executable values', async () => {
    const owner = lifetime();
    const registry = new ContributionRegistry(() => undefined);
    const point = extensionPoint<{ run(): Promise<void> }>('commands');
    const pending = Promise.withResolvers<void>();
    const publications = new Publications();
    const contributions = registry.scope(owner, publications, 'plugin');
    contributions.add(point, 'run', { run: () => pending.promise });
    const view = registry.view<{ run(): Promise<void> }>(point.id);
    publications.commit();
    const invocation = view.use({ installation: 'plugin', key: 'run' }, (command) => command.run());
    expect(owner.busy).toBe(true);
    pending.resolve();
    await invocation;
    await owner.stop();
    await expect(
      view.use({ installation: 'plugin', key: 'run' }, (command) => command.run()),
    ).rejects.toThrow('not available');
  });

  it('retains failed release obligations and never blindly retries them', async () => {
    const owner = lifetime();
    const failure = new Error('resource still live');
    const release = vi.fn<() => void>(() => {
      throw failure;
    });
    const context = owner.createContext();
    const cleanup = context.defer(release);
    await expect(cleanup[Symbol.asyncDispose]()).rejects.toBe(failure);
    await expect(owner.stop()).rejects.toBeInstanceOf(AggregateError);
    await expect(owner.stop()).rejects.toBeInstanceOf(AggregateError);
    expect(release).toHaveBeenCalledOnce();
    expect(owner.snapshot()).toMatchObject({
      phase: 'quarantined',
      cleanups: 1,
      unresolved: [{ kind: 'cleanup', error: { message: 'resource still live' } }],
    });
    expect(() => context.defer(() => undefined)).toThrow('closed');
  });

  it('interrupts blocking IO before joining tasks and finally releases resources', async () => {
    const owner = lifetime();
    const blockedOperation = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    const trace: string[] = [];
    owner.signal.onAbort(() => {
      trace.push('abort');
    });
    owner.interrupt(() => {
      trace.push('interrupt');
      blockedOperation.resolve();
    });
    owner.defer(() => {
      trace.push('release');
    });
    owner.spawn(async () => {
      started.resolve();
      await blockedOperation.promise;
      trace.push('joined');
    });
    await started.promise;
    await owner.stop();
    expect(trace).toEqual(['abort', 'interrupt', 'joined', 'release']);
  });

  it('lets an abort listener withdraw the interruption it made unnecessary', async () => {
    const owner = lifetime();
    const interrupt = vi.fn<() => void>();
    const interruption = owner.interrupt(interrupt);
    owner.signal.onAbort(() => interruption[Symbol.dispose]());
    await owner.stop();
    expect(interrupt).not.toHaveBeenCalled();
  });

  it('starts every interruption before waiting for any of them to release blocked work', async () => {
    const owner = lifetime();
    const blockedOperation = Promise.withResolvers<void>();
    const finalCleanup = vi.fn<() => void>();
    owner.defer(finalCleanup);
    const task = owner.spawn(() => blockedOperation.promise);
    const interruptOperation = vi.fn<() => void>(blockedOperation.resolve);
    owner.interrupt(interruptOperation);
    owner.interrupt(() => task.result);
    await owner.stop();
    expect(interruptOperation).toHaveBeenCalledOnce();
    expect(finalCleanup).toHaveBeenCalledOnce();
  });

  it('retains failed interruptions independently after every interruption was attempted', async () => {
    const owner = lifetime();
    const first = new Error('socket interrupt failed');
    const second = new Error('reader interrupt failed');
    const interrupted = vi.fn<() => void>();
    owner.interrupt(() => {
      throw first;
    });
    owner.interrupt(interrupted);
    owner.interrupt(() => {
      throw second;
    });
    await expect(owner.stop()).rejects.toMatchObject({ errors: [second, first] });
    expect(interrupted).toHaveBeenCalledOnce();
    expect(owner.snapshot()).toMatchObject({
      phase: 'quarantined',
      interrupts: 2,
      unresolved: [
        { kind: 'interrupt', error: { message: second.message } },
        { kind: 'interrupt', error: { message: first.message } },
      ],
    });
  });

  it('cancels owned tasks and children even when plugin listeners return false', async () => {
    const owner = lifetime();
    owner.signal.onAbort(() => false);
    const child = owner.child('operation');
    child.signal.onAbort(() => false);
    const entered = Promise.withResolvers<CancellationSignal>();
    const gate = Promise.withResolvers<void>();
    const task = child.spawn((signal) => {
      entered.resolve(signal);
      return gate.promise;
    });
    const taskSignal = await entered.promise;
    owner.interrupt(() => task.result);
    const closing = owner.stop();
    try {
      expect([child.signal.aborted, taskSignal.aborted]).toEqual([true, true]);
    } finally {
      gate.resolve();
      await closing;
    }
  });

  it('inspects, borrows from and drains deep ownership without using the JS call stack', async () => {
    const owner = lifetime();
    let deepest = owner.createContext();
    const depth = 6000;
    for (let level = 0; level < depth; level++) deepest = deepest.child('nested');
    const leaf = owner.resolveOwner(deepest);
    const trace: string[] = [];
    owner.defer(() => trace.push('root'));
    deepest.defer(() => trace.push('leaf'));
    leaf.registerPublication(() => trace.push('withdraw'));
    let snapshot = owner.snapshot();
    let count = 0;
    while (snapshot.children.length) {
      count++;
      snapshot = snapshot.children[0]!;
    }
    expect(count).toBe(depth);
    const gate = Promise.withResolvers<void>();
    const borrowed = leaf.borrow(() => gate.promise);
    expect(owner.busy).toBe(true);
    gate.resolve();
    await borrowed;
    await owner.stop();
    expect(trace).toEqual(['withdraw', 'leaf', 'root']);
    expect(owner.snapshot().children).toEqual([]);
  });

  it('owns setup work until it settles without background error reporting', async () => {
    const report = vi.fn<(error: unknown) => void>();
    const owner = lifetime({ report });
    const pending = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    const work = owner.run(async (signal) => {
      started.resolve();
      await pending.promise;
      signal.throwIfAborted();
    });
    await started.promise;
    const rejected = work.catch((error) => error);
    let stopped = false;
    const stopping = owner.stop().then(() => {
      stopped = true;
    });
    await Promise.resolve();
    expect(stopped).toBe(false);
    expect(owner.snapshot().tasks).toBe(1);
    pending.resolve();
    expect(await rejected).toMatchObject({ name: 'AbortError' });
    await stopping;
    expect(report).not.toHaveBeenCalled();
  });

  it('keeps parent resources until a timed out child actually finishes', async () => {
    const owner = lifetime({ shutdownDeadline: afterMilliseconds(10) });
    const child = owner.child('pending-child');
    const pending = Promise.withResolvers<void>();
    let released = false;
    owner.defer(() => {
      released = true;
    });
    const task = child.spawn(() => pending.promise);
    await expect(child[Symbol.asyncDispose]()).rejects.toMatchObject({ code: 'SHUTDOWN_TIMEOUT' });
    await expect(owner.stop()).rejects.toMatchObject({ code: 'SHUTDOWN_TIMEOUT' });
    expect(released).toBe(false);
    pending.resolve();
    await task.result;
    await expect(owner.settled).resolves.toBeUndefined();
    expect(released).toBe(true);
    expect(owner.phase).toBe('disposed');
  });

  it('retains parent resources after a child release fails', async () => {
    const owner = lifetime();
    const parentRelease = vi.fn<() => void>();
    const childRelease = vi.fn<() => void>(() => {
      throw new Error('child still owns its resource');
    });
    owner.defer(parentRelease);
    owner.child('child').defer(childRelease);
    await expect(owner.stop()).rejects.toThrow('unresolved cleanup obligations');
    expect(parentRelease).not.toHaveBeenCalled();
    expect(childRelease).toHaveBeenCalledOnce();
    expect(owner.snapshot()).toMatchObject({
      phase: 'quarantined',
      cleanups: 1,
      children: [{ phase: 'quarantined', cleanups: 1, unresolved: [{ kind: 'cleanup' }] }],
    });
    await expect(owner.stop()).rejects.toThrow('unresolved cleanup obligations');
    expect(parentRelease).not.toHaveBeenCalled();
    expect(childRelease).toHaveBeenCalledOnce();
  });

  it('quarantines a timed out shutdown while retaining pending work', async () => {
    const owner = lifetime({ shutdownDeadline: afterMilliseconds(10) });
    const pending = Promise.withResolvers<void>();
    const task = owner.spawn(() => pending.promise);
    const stopping = owner.stop();
    await expect(stopping).rejects.toMatchObject({ code: 'SHUTDOWN_TIMEOUT' });
    expect(owner.snapshot()).toMatchObject({
      phase: 'quarantined',
      tasks: 1,
      unresolved: [{ kind: 'shutdown' }],
    });
    pending.resolve();
    await task.result;
    await expect(owner.settled).resolves.toBeUndefined();
    expect(owner.snapshot()).toMatchObject({ phase: 'disposed', tasks: 0, unresolved: [] });
  });
});

it.each(['use', 'acquire'] as const)(
  'preserves structural ownership when %s receives an existing child Lifetime',
  async (operation) => {
    const root = lifetime();
    const parent = root.child('parent');
    const child = parent.child('child');
    const release = vi.fn<() => void>();
    child.defer(release);
    for (const resource of [child, parent]) {
      await expect(async () => {
        if (operation === 'use') child.use(resource);
        else await child.acquire(() => resource);
      }).rejects.toThrow('Owned control handles cannot be adopted as resources');
    }
    expect(root.snapshot().children[0]?.children[0]).toMatchObject({
      cleanups: 1,
      acquisitions: 0,
    });
    await root.stop();
    expect(release).toHaveBeenCalledOnce();
  },
);
