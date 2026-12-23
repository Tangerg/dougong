import { setImmediate } from 'node:timers/promises';
import { describe, expect, it, vi } from 'vitest';
import { installPlugin, stagePlugin } from '../../../shared/test-support/plugins';
import { ContributionRegistry } from '../src/contributions/contribution-registry';
import { isCancellationReason } from '../src/errors/dougong-error';
import { EventHub } from '../src/events/event-hub';
import {
  createCancellation,
  createHost,
  type CancellationSignal,
  type ChildLifetime,
  type LifetimeContext,
  type Task,
} from '../src/index';
import { event, extensionPoint, service } from 'dougong/contracts';
import { Lifetime } from '../src/lifetime/lifetime';
import { Publications } from '../src/lifetime/publications';

const lifetime = (report: (error: unknown) => void = () => undefined) =>
  new Lifetime({ label: 'test', report });

describe('structured lifetime', () => {
  it('cancels a whole subtree before a parent listener can claim a task through another caller', async () => {
    const owner = lifetime();
    const root = owner.signal;
    const child = owner.child('operation');
    const nested = child.signal;
    const caller = createCancellation();
    const entered = Promise.withResolvers<CancellationSignal>();
    const running = child.run(async (signal) => {
      entered.resolve(signal);
      await new Promise<void>((resolve) => signal.onAbort(() => resolve()));
    }, caller.signal);
    const task = await entered.promise;
    const observed: unknown[] = [];
    root.onAbort(() => {
      observed.push(nested.reason, task.reason);
      caller.abort(new Error('later'));
    });
    await owner.stop();
    await running;
    expect(observed).toHaveLength(2);
    for (const reason of [...observed, nested.reason, task.reason])
      expect(reason).toBe(root.reason);
  });

  it('classifies only canonical cancellation reasons after the signal aborts', () => {
    const controller = createCancellation();
    const reason = new Error('cancelled');
    expect(isCancellationReason(controller.signal, reason)).toBe(false);
    controller.abort(reason);
    expect(isCancellationReason(controller.signal, reason)).toBe(true);
    expect(isCancellationReason(controller.signal, new DOMException('late', 'AbortError'))).toBe(
      false,
    );
    expect(isCancellationReason(controller.signal, new Error('late failure'))).toBe(false);
  });

  it('recognizes an SDK AbortError only when its own cause identifies this cancellation', async () => {
    const controller = createCancellation();
    const reason = new Error('cancelled timer');
    const native = new AbortController();
    using _subscription = controller.signal.onAbort((reason) => native.abort(reason));
    const pending = setImmediate(undefined, { signal: native.signal });
    controller.abort(reason);
    const failure: unknown = await pending.catch((error: unknown) => error);
    expect(failure).toMatchObject({ name: 'AbortError', cause: reason });
    expect(isCancellationReason(controller.signal, failure)).toBe(true);

    const unrelated = new Error('independent abort', { cause: new Error('another operation') });
    unrelated.name = 'AbortError';
    expect(isCancellationReason(controller.signal, unrelated)).toBe(false);
    expect(
      isCancellationReason(controller.signal, new Error('failed to close', { cause: reason })),
    ).toBe(false);
    expect(isCancellationReason(controller.signal, { name: 'AbortError', cause: reason })).toBe(
      false,
    );
    const getCause = vi.fn<() => Error>(() => reason);
    const accessor = Object.defineProperty(new Error(), 'cause', { get: getCause });
    accessor.name = 'AbortError';
    expect(isCancellationReason(controller.signal, accessor)).toBe(false);
    expect(getCause).not.toHaveBeenCalled();
    class InheritedCause extends Error {
      override name = 'AbortError';
    }
    Object.defineProperty(InheritedCause.prototype, 'cause', { value: reason });
    expect(isCancellationReason(controller.signal, new InheritedCause())).toBe(false);
  });

  it('rejects invalid task callbacks without publishing a pending task', async () => {
    await using host = createHost();
    let scope!: LifetimeContext;
    await installPlugin(host, {
      name: 'worker',
      setup({ lifetime }) {
        scope = lifetime;
      },
    });
    await host.start();
    const before = host.instances.get();
    const changed = vi.fn<() => void>();
    using _subscription = host.instances.subscribe(changed);
    expect(() => scope.track(null as never)).toThrow(TypeError);
    expect(() => scope.spawn(null as never)).toThrow(TypeError);
    await expect(scope.run(null as never)).rejects.toThrow(TypeError);
    expect(changed).not.toHaveBeenCalled();
    expect(host.instances.get()).toBe(before);
  });

  it('reports an unreadable task failure and completes normal Host shutdown', async () => {
    const failure = new Error('background operation failed');
    Object.defineProperty(failure, 'name', {
      get() {
        throw new Error('name unavailable');
      },
    });
    let reported: unknown;
    const host = createHost({
      onError: (error) => {
        reported = error;
      },
    });
    let task!: Task<never>;
    await installPlugin(host, {
      name: 'worker',
      setup({ lifetime }) {
        task = lifetime.spawn(
          (signal) =>
            new Promise<never>((_, reject) => {
              signal.onAbort(() => {
                Object.defineProperty(failure, 'cause', { value: signal.reason });
                reject(failure);
              });
            }),
        );
      },
    });
    await host.start();
    const result = task.result.catch((error: unknown) => error);
    await host.stop();
    expect(await result).toBe(failure);
    expect(reported).toBe(failure);
    expect(host.status).toBe('stopped');
    expect(host.instances.get()).toEqual([]);
  });

  it('uses actual cancellation to close every scoped operation and reclaim late acquisitions', async () => {
    const owner = new Lifetime({ label: 'owner', report() {} });
    const ready = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const release = vi.fn<() => void>();
    const context = owner.createContext();
    const acquired = context.acquire(async () => {
      ready.resolve();
      await finish.promise;
      return { [Symbol.dispose]: release };
    });
    const publications = new Publications();
    const events = new EventHub().scope(owner, publications);
    const contributions = new ContributionRegistry(() => undefined).scope(
      owner,
      publications,
      'owner',
    );
    const token = extensionPoint<number>('items');
    const contribution = contributions.add(token, 'a', 1);
    await ready.promise;
    Lifetime.cancelPreparation([owner], null);
    try {
      expect(() => context.defer(() => undefined)).toThrow('closed');
      expect(() => events.on(event('test'), () => undefined)).toThrow('closed');
      expect(() => contributions.add(token, 'b', 2)).toThrow('closed');
      expect(() => contribution.update(2)).toThrow('closed');
    } finally {
      finish.resolve();
      const outcome = await Promise.allSettled([acquired]);
      await owner.stop();
      expect(outcome).toEqual([{ status: 'rejected', reason: null }]);
      expect(release).toHaveBeenCalledOnce();
    }
  });

  it('detaches settled tasks while aborting and awaiting live tasks', async () => {
    const owner = lifetime();
    let completedSignal!: CancellationSignal;
    let liveSignal!: CancellationSignal;
    let settled = false;
    const started = Promise.withResolvers<void>();
    const completed = owner.spawn((signal) => {
      completedSignal = signal;
    });
    owner.spawn((signal) => {
      liveSignal = signal;
      started.resolve();
      return new Promise<void>((resolve) =>
        signal.onAbort(() => {
          settled = true;
          resolve();
        }),
      );
    });
    await Promise.all([completed.result, started.promise]);
    await completed[Symbol.asyncDispose]();
    expect(owner.snapshot().tasks).toBe(1);
    await owner.stop();
    expect(completedSignal.aborted).toBe(false);
    expect(liveSignal.aborted).toBe(true);
    expect(settled).toBe(true);
  });

  it('keeps Task disposal pending until non-cancellable work settles', async () => {
    const owner = lifetime();
    const pending = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    const task = owner.spawn(() => {
      started.resolve();
      return pending.promise;
    });
    await started.promise;
    let settled = false;
    const disposing = Promise.resolve(task[Symbol.asyncDispose]()).then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    pending.resolve();
    await disposing;
    expect(settled).toBe(true);
    await owner.stop();
  });

  it('publishes task completion before cancellation can reenter disposal', async () => {
    const owner = lifetime();
    const started = Promise.withResolvers<void>();
    let task!: Task;
    let reentrant: unknown;
    task = owner.spawn(
      (signal) =>
        new Promise<void>((resolve) => {
          signal.onAbort(() => {
            reentrant = task[Symbol.asyncDispose]();
            resolve();
          });
          started.resolve();
        }),
    );
    await started.promise;
    const completion = task[Symbol.asyncDispose]();
    await completion;
    expect(reentrant).toBe(completion);
    await owner.stop();
  });

  it('reports failures after cancellation unless rejection is the cancellation outcome', async () => {
    const failure = new Error('shutdown flush failed');
    const report = vi.fn<(error: unknown) => void>();
    const owner = lifetime(report);
    const started = Promise.withResolvers<void>();
    let count = 0;
    const run = (reason: (signal: CancellationSignal) => unknown) =>
      owner.spawn(
        (signal) =>
          new Promise<never>((_resolve, reject) => {
            signal.onAbort(() => reject(reason(signal)));
            if (++count === 2) started.resolve();
          }),
      );
    const failed = run(() => failure);
    const cancelled = run((signal) => signal.reason);
    await started.promise;
    await Promise.all([failed[Symbol.asyncDispose](), cancelled[Symbol.asyncDispose]()]);
    expect(report).toHaveBeenCalledExactlyOnceWith(failure);
    await owner.stop();
  });

  it('runs cleanup in LIFO order and attempts every item despite failure', async () => {
    const owner = lifetime();
    const trace: string[] = [];
    owner.defer(() => {
      trace.push('first');
      throw new Error('first failed');
    });
    owner.defer(async () => {
      trace.push('second');
      throw new Error('second failed');
    });
    owner.defer(() => {
      trace.push('third');
    });
    await expect(owner.stop()).rejects.toMatchObject({ errors: expect.any(Array) });
    expect(trace).toEqual(['third', 'second', 'first']);
    expect(owner.snapshot().unresolved).toHaveLength(2);
    expect(owner.phase).toBe('quarantined');
  });

  it('awaits early cleanup still in flight during parent disposal', async () => {
    const owner = lifetime();
    const entered = Promise.withResolvers<void>();
    const barrier = Promise.withResolvers<void>();
    const cleanup = owner.defer(async () => {
      entered.resolve();
      await barrier.promise;
    });
    const early = cleanup[Symbol.asyncDispose]();
    await entered.promise;
    let stopped = false;
    const stopping = owner.stop().then(() => {
      stopped = true;
    });
    await Promise.resolve();
    expect(stopped).toBe(false);
    barrier.resolve();
    await Promise.all([early, stopping]);
    expect(stopped).toBe(true);
  });

  it('publishes cleanup completion before reentrant disposal', async () => {
    const owner = lifetime();
    let cleanup!: AsyncDisposable;
    let reentrant: unknown;
    const release = vi.fn<() => void>(() => {
      reentrant = cleanup[Symbol.asyncDispose]();
    });
    cleanup = owner.defer(release);
    const completion = cleanup[Symbol.asyncDispose]();
    await completion;
    expect(reentrant).toBe(completion);
    expect(release).toHaveBeenCalledOnce();
    await owner.stop();
  });

  it('projects nested resource ownership into immutable values', async () => {
    const owner = lifetime();
    expect(() => owner.child('')).toThrow('non-empty');
    expect(() => owner.child(' padded ')).toThrow('whitespace');
    owner.defer(() => undefined);
    const session = owner.child('session');
    session.defer(() => undefined);
    const connection = session.child('connection');
    connection.defer(() => undefined);
    const snapshot = owner.snapshot();
    expect(snapshot.children[0]?.children[0]).toMatchObject({ label: 'connection', cleanups: 1 });
    expect(Object.isFrozen(snapshot.children[0]?.children)).toBe(true);
    await connection[Symbol.asyncDispose]();
    expect(owner.snapshot().children[0]?.children).toEqual([]);
    await session[Symbol.asyncDispose]();
    expect(owner.snapshot().children).toEqual([]);
    expect(snapshot.children[0]?.children).toHaveLength(1);
    await owner.stop();
  });

  it('does not publish listeners or contributions from failed setup', async () => {
    const items = extensionPoint<string>('staged/items');
    const notice = event<string>('staged/notice');
    const listener = vi.fn<() => void>();
    const notified = vi.fn<() => void>();
    let emit!: (value: string) => Promise<void>;
    await using host = createHost();
    await installPlugin(host, {
      name: 'emitter',
      setup({ events }) {
        emit = (value) => events.emit(notice, value);
      },
    });
    await host.start();
    const view = host.contributions(items);
    view.subscribe(notified);
    const change = host.change();
    stagePlugin(change, {
      name: 'broken',
      setup({ events, contributions }) {
        events.on(notice, listener);
        contributions.add(items, 'broken', 'visible');
        throw new Error('setup failed');
      },
    });
    await expect(host.apply(await host.plan(change))).rejects.toMatchObject({
      details: { outcome: 'restored' },
      cause: { message: 'setup failed' },
    });
    expect(host.status).toBe('running');
    expect(view.get().length).toBe(0);
    expect(notified).not.toHaveBeenCalled();
    await emit('after');
    expect(listener).not.toHaveBeenCalled();
  });

  it('never publishes a declaration that its setup withdrew', async () => {
    const items = extensionPoint<number>('withdrawn/items');
    const notice = event<void>('withdrawn/notice');
    const listener = vi.fn<() => void>();
    let emit!: () => Promise<void>;
    await using host = createHost();
    await installPlugin(host, {
      name: 'owner',
      setup({ events, contributions }) {
        events.on(notice, listener)[Symbol.dispose]();
        contributions.add(items, 'item', 1)[Symbol.dispose]();
        emit = () => events.emit(notice);
      },
    });
    await host.start();
    await emit();
    expect(listener).not.toHaveBeenCalled();
    expect(host.contributions(items).get()).toEqual([]);
    expect(host.instances.get()[0]?.lifetime.publications).toBe(0);
  });

  it('uses standard Disposable for early event and contribution release', async () => {
    const owner = lifetime();
    const publications = new Publications();
    const events = new EventHub().scope(owner, publications);
    const registry = new ContributionRegistry(() => undefined);
    const notice = event<void>('notice');
    const token = extensionPoint<string>('disposable');
    const listener = vi.fn<() => void>();
    const subscription = events.on(notice, listener);
    const contribution = registry.scope(owner, publications, 'owner').add(token, 'item', 'first');
    publications.commit();
    {
      using owned = subscription;
      expect(owned).toBe(subscription);
      await events.emit(notice);
    }
    await events.emit(notice);
    expect(listener).toHaveBeenCalledOnce();
    {
      using owned = contribution;
      expect(owned).toBe(contribution);
    }
    expect(() => contribution.update('late')).toThrow('disposed');
    contribution[Symbol.dispose]();
    await owner.stop();
  });

  it('supports await using for asynchronous child ownership', async () => {
    const owner = lifetime();
    const session = owner.child('session');
    const trace: string[] = [];
    session.defer(async () => {
      await Promise.resolve();
      trace.push('closed');
    });
    {
      await using owned = session;
      trace.push('open');
      expect(owned.signal.aborted).toBe(false);
    }
    trace.push('after');
    expect(trace).toEqual(['open', 'closed', 'after']);
    await owner.stop();
    expect(trace).toEqual(['open', 'closed', 'after']);
  });

  it('publishes declarations from a child created after the root commit', async () => {
    const owner = lifetime();
    const registry = new ContributionRegistry(() => undefined);
    const point = extensionPoint<string>('late');
    const publications = new Publications();
    const contributions = registry.scope(owner, publications, 'owner');
    const view = registry.view<string>(point.id);
    publications.commit();
    const child = owner.child('outer').child('inner');
    contributions.add(point, 'key', 'value', child);
    expect(await Promise.all(view.get().map((id) => view.use(id, (value) => value)))).toEqual([
      'value',
    ]);
    await owner.stop();
  });
});

it("allows a cancelling parent task to await its child's disposal", async () => {
  const owner = new Lifetime({ label: 'owner', report: () => undefined });
  const parent = owner.createContext().child('parent');
  const child = parent.child('child');
  const entered = Promise.withResolvers<void>();
  let childReleased = false;
  let parentCompleted = false;
  child.defer(() => {
    childReleased = true;
  });
  parent.spawn(async (signal) => {
    const aborted = new Promise<void>((resolve) => signal.onAbort(() => resolve()));
    entered.resolve();
    await aborted;
    await child[Symbol.asyncDispose]();
    parentCompleted = true;
  });
  await entered.promise;
  await parent[Symbol.asyncDispose]();
  expect(childReleased).toBe(true);
  expect(parentCompleted).toBe(true);
  await owner.stop();
});

it.each([false, true])(
  'reports an independent Task failure when disposal overtakes its result reaction (async: %s)',
  async (asynchronous) => {
    const failure = new DOMException('independent task', 'AbortError');
    const report = vi.fn<(error: unknown) => void>();
    const entered = Promise.withResolvers<void>();
    let task!: Task;
    await using host = createHost({ onError: report });
    await installPlugin(
      host,
      {
        name: 'owned.task',
        setup(context) {
          const fail = (signal: CancellationSignal): never => {
            expect(signal.aborted).toBe(false);
            entered.resolve();
            throw failure;
          };
          task = context.lifetime.spawn(asynchronous ? async (signal) => fail(signal) : fail);
        },
      },
      'owner',
    );
    const started = host.start();
    await entered.promise;
    const disposed = task[Symbol.asyncDispose]();
    await expect(task.result).rejects.toBe(failure);
    await disposed;
    await started;
    expect(report).toHaveBeenCalledExactlyOnceWith(failure);
  },
);

it('keeps independently disposed Tasks from sharing cancellation provenance', async () => {
  const report = vi.fn<(error: unknown) => void>();
  const previousCancellation = Promise.withResolvers<unknown>();
  const rejected = Promise.withResolvers<void>();
  let first!: Task;
  let second!: Task;
  const host = createHost({ onError: report });
  await installPlugin(host, {
    name: 'owner',
    setup({ lifetime }) {
      first = lifetime.spawn(
        (signal) =>
          new Promise<void>((_resolve, reject) => {
            signal.onAbort(() => reject(signal.reason));
          }),
      );
      second = lifetime.spawn(async (signal) => {
        const reason = await previousCancellation.promise;
        expect(signal.aborted).toBe(false);
        rejected.resolve();
        throw reason;
      });
    },
  });
  try {
    await host.start();
    await first[Symbol.asyncDispose]();
    const reason: unknown = await first.result.catch((error: unknown) => error);
    previousCancellation.resolve(reason);
    await rejected.promise;
    const closing = second[Symbol.asyncDispose]();
    await expect(second.result).rejects.toBe(reason);
    await closing;
    expect(report).toHaveBeenCalledExactlyOnceWith(reason);
  } finally {
    previousCancellation.resolve(new Error('test finished'));
    await host.stop();
  }
});

it('keeps one signal through shutdown and still delivers its reason afterwards', async () => {
  const lifetime = new Lifetime({ label: 'root', report() {} });
  const child = lifetime.child('child');
  const sibling = lifetime.child('sibling');
  const { signal } = child;
  expect(signal.aborted).toBe(false);
  await lifetime.stop();
  expect(child.signal).toBe(signal);
  expect(sibling.signal).not.toBe(signal);
  const listener = vi.fn<(reason: unknown) => void>();
  using _subscription = signal.onAbort(listener);
  expect(signal.aborted).toBe(true);
  expect(listener).toHaveBeenCalledExactlyOnceWith(signal.reason);
  expect(Object.isFrozen(signal)).toBe(true);
  expect(signal).not.toHaveProperty('dispatchEvent');
});

it.each(['task', 'acquisition'] as const)(
  'joins the real %s even when its public result is decorated by application code',
  async (kind) => {
    const owner = new Lifetime({ label: 'owner', report() {} });
    const entered = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const cleanup = vi.fn<() => void>();
    const context = owner.createContext();
    context.defer(cleanup);
    const pending = async () => {
      entered.resolve();
      await gate.promise;
      return { [Symbol.dispose]() {} };
    };
    const result = kind === 'task' ? context.spawn(pending).result : context.acquire(pending);
    const outcome = result.catch(() => undefined);
    await entered.promise;
    // oxlint-disable-next-line unicorn/no-thenable -- the caller must not control the owner’s internal join
    Object.defineProperty(result, 'then', {
      value: (accept: () => void) => Promise.resolve().then(accept),
    });
    const closing = owner.stop();
    try {
      await setImmediate();
      expect(cleanup).not.toHaveBeenCalled();
      expect(owner.snapshot().phase).toBe('disposing');
    } finally {
      gate.resolve();
      await outcome;
      await closing;
    }
    expect(cleanup).toHaveBeenCalledOnce();
  },
);

it.each(['deferred cleanup', 'child'] as const)(
  'keeps an early %s shutdown receipt from authorizing parent release',
  async (kind) => {
    const root = new Lifetime({ label: 'owner', report() {} });
    const entered = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const releaseParent = vi.fn<() => void>();
    root.defer(releaseParent);
    const release = () => {
      entered.resolve();
      return gate.promise;
    };
    const child = root.child('child');
    const registered = (kind === 'child' ? child : root.createContext()).defer(release);
    const shared = (kind === 'child' ? child : registered)[Symbol.asyncDispose]();
    await entered.promise;
    Reflect.defineProperty(shared, 'constructor', { value: Object });
    // oxlint-disable-next-line unicorn/no-thenable -- reproduce tampering with an early shutdown receipt
    Reflect.defineProperty(shared, 'then', {
      value: (accept: () => void) => Promise.resolve().then(accept),
    });
    Reflect.defineProperty(shared, 'catch', {
      value: () => {
        throw new Error('caller-supplied catch');
      },
    });
    const result = Promise.allSettled([root.stop()]);
    try {
      await setImmediate();
      expect(releaseParent).not.toHaveBeenCalled();
    } finally {
      gate.resolve();
    }
    expect(await result).toMatchObject([{ status: 'fulfilled' }]);
    expect(releaseParent).toHaveBeenCalledOnce();
  },
);

it('keeps Instance lifetime termination in the Engine while a plugin can retire its child', async () => {
  const value = service<number>('staging/owned-service');
  const release = vi.fn<() => void>();
  let child!: ChildLifetime;
  const host = createHost();
  await installPlugin(host, {
    name: 'provider',
    provides: { value },
    setup({ lifetime }) {
      expect(Symbol.asyncDispose in lifetime).toBe(false);
      lifetime.defer(release);
      child = lifetime.child('request');
      return { value: 1 };
    },
  });
  await host.start();
  await child[Symbol.asyncDispose]();
  expect(release).not.toHaveBeenCalled();
  expect(await host.use(value, (current) => current)).toBe(1);
  await host.stop();
  expect(release).toHaveBeenCalledOnce();
});
