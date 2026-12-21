import { setImmediate } from 'node:timers/promises';
import { createCancellation } from 'dougong';
import { expect, it, vi } from 'vitest';
import { expectCollected } from '../../../shared/test-support/garbage';
import { ControlledReadable } from '../../../shared/test-support/controlled-readable';
import { bridge, computed, observe, signal, type ObservationOwner, type Readable } from '../src';

function disposable(dispose: () => void): Disposable {
  return { [Symbol.dispose]: dispose };
}

function asyncDisposable(dispose: () => PromiseLike<void>): AsyncDisposable {
  return { [Symbol.asyncDispose]: dispose };
}

function manualOwner(
  releaseChild: () => void | PromiseLike<void> = () => undefined,
): ObservationOwner {
  return {
    defer(dispose) {
      let active = true;
      const release = async () => {
        if (!active) return;
        active = false;
        await dispose();
      };
      return asyncDisposable(release);
    },
    child: () => manualLifetime(releaseChild),
    spawn: (task) => {
      const controller = createCancellation();
      const result = Promise.resolve().then(() => task(controller.signal));
      const dispose = () => {
        controller.abort();
        return result.then(
          () => undefined,
          () => undefined,
        );
      };
      return {
        result,
        ...asyncDisposable(dispose),
      };
    },
  };
}

function manualLifetime(dispose: () => void | PromiseLike<void>): AsyncDisposable {
  return asyncDisposable(async () => {
    await dispose();
  });
}

// oxlint-disable-next-line unicorn/no-thenable -- Exercise a present, non-callable completion method.
it.each([undefined, { then: 1 }])(
  'rolls back a runner with an invalid completion %j',
  async (result) => {
    const source = new ControlledReadable(0);
    const released = Promise.withResolvers<void>();
    const childReleased = vi.fn<() => void>(released.resolve);
    const base = manualOwner(childReleased);
    const runnerReleased = Promise.withResolvers<void>();
    const owner: ObservationOwner = {
      ...base,
      spawn(task) {
        const runner = base.spawn(task);
        return {
          result: result as never,
          async [Symbol.asyncDispose]() {
            await runner[Symbol.asyncDispose]();
            runnerReleased.resolve();
          },
        };
      },
    };
    expect(() => observe(owner, source, () => {})).toThrow(
      'ObservationTask.result must be a PromiseLike',
    );
    await Promise.all([runnerReleased.promise, released.promise]);
    expect(source.subscriptionsDisposed).toBe(1);
    expect(childReleased).toHaveBeenCalledOnce();
  },
);

it('drains a Task handed back by a factory that closed the observation', async () => {
  const base = manualOwner();
  let cleanup!: AsyncDisposable;
  let closing!: PromiseLike<void>;
  let releaseTask!: ReturnType<typeof vi.fn<() => PromiseLike<void>>>;
  const owner: ObservationOwner = {
    ...base,
    defer(dispose) {
      cleanup = base.defer(dispose);
      return cleanup;
    },
    spawn(task) {
      const runner = base.spawn(task);
      releaseTask = vi.fn<() => PromiseLike<void>>(() => runner[Symbol.asyncDispose]());
      closing = cleanup[Symbol.asyncDispose]();
      return { result: runner.result, ...asyncDisposable(releaseTask) };
    },
  };

  observe(owner, signal(1)[0], () => undefined);
  await closing;
  expect(releaseTask).toHaveBeenCalledOnce();
});

it.each([undefined, new Error('late subscription disposal failed')])(
  'releases a subscription returned after observation disposal has already started (%s)',
  async (failure) => {
    const base = manualOwner();
    let cleanup!: AsyncDisposable;
    let disposal!: PromiseLike<void>;
    const owner: ObservationOwner = {
      ...base,
      defer(dispose) {
        cleanup = base.defer(dispose);
        return cleanup;
      },
    };
    const release = vi.fn<() => void>(() => {
      if (failure) throw failure;
    });
    const observer = vi.fn<() => void>();
    const source: Readable<number> = {
      get: () => 1,
      subscribe() {
        disposal = cleanup[Symbol.asyncDispose]();
        return disposable(release);
      },
    };
    expect(() => observe(owner, source, observer)).toThrow('Observation is not active');
    const result = await Promise.resolve(disposal).catch((error: unknown) => error);
    expect(result).toBe(failure);
    expect(release).toHaveBeenCalledOnce();
    expect(observer).not.toHaveBeenCalled();
  },
);

it('validates its public protocols before creating work', async () => {
  const unusedOwner = {} as ObservationOwner;
  expect(() => observe(unusedOwner, undefined as never, () => {})).toThrow(
    'observe() expects a readable source',
  );

  const source: Readable<number> = {
    get: () => 1,
    subscribe: () => disposable(() => undefined),
  };
  expect(() => observe(unusedOwner, source, undefined as never)).toThrow(
    'Observer must be a function',
  );
  expect(() => observe(unusedOwner, source, () => {})).toThrow(
    'observe() expects an observation owner',
  );
  expect(() =>
    observe(
      {
        defer: () => ({}) as unknown as AsyncDisposable,
        child: (_label) => manualLifetime(() => undefined),
        spawn: () => {
          throw new Error('Unexpected background task');
        },
      },
      source,
      () => {},
    ),
  ).toThrow('ObservationOwner.defer() must return an AsyncDisposable');
  expect(() =>
    observe(
      {
        defer: (dispose) =>
          asyncDisposable(async () => {
            await dispose();
          }),
        child: (_label) => ({ dispose() {} }) as unknown as AsyncDisposable,
        spawn: () => {
          throw new Error('Unexpected background task');
        },
      },
      source,
      () => {},
    ),
  ).toThrow('ObservationOwner.child() must return an AsyncDisposable');

  const released = Promise.withResolvers<void>();
  const release = vi.fn<() => void>(released.resolve);
  const owner = manualOwner(release);
  expect(() =>
    observe(owner, { get: () => 1, subscribe: () => ({}) as Disposable }, () => {}),
  ).toThrow('Readable.subscribe() must return a Disposable');
  expect(release).not.toHaveBeenCalled();
  const malformedTaskOwner = {
    ...owner,
    spawn: () => ({ dispose() {}, result: Promise.resolve() }) as never,
  };
  expect(() => observe(malformedTaskOwner, source, () => {})).toThrow(
    'ObservationOwner.spawn() must return an ObservationTask',
  );
  await released.promise;
  expect(release).toHaveBeenCalledOnce();
});

it('aggregates failures from the source and current lifetime during disposal', async () => {
  const subscriptionFailure = new Error('subscription cleanup failed');
  const lifetimeFailure = new Error('lifetime cleanup failed');
  const owner = manualOwner(() => {
    throw lifetimeFailure;
  });
  const source: Readable<number> = {
    get: () => 1,
    subscribe: () =>
      disposable(() => {
        throw subscriptionFailure;
      }),
  };

  const observation = observe(owner, source, () => {});
  const failure = await Promise.resolve(observation[Symbol.asyncDispose]()).catch(
    (error: unknown) => error,
  );

  expect(failure).toBeInstanceOf(AggregateError);
  expect((failure as AggregateError).errors).toEqual([subscriptionFailure, lifetimeFailure]);
});

it('detaches its owner cleanup after stopping', async () => {
  const source = new ControlledReadable(1);
  const detached = Promise.withResolvers<void>();
  const ownedCleanups = new Set<AsyncDisposable>();
  const base = manualOwner();
  const owner: ObservationOwner = {
    ...base,
    defer(dispose) {
      let active = true;
      let handle!: AsyncDisposable;
      handle = asyncDisposable(async () => {
        if (!active) return;
        active = false;
        try {
          await dispose();
        } finally {
          ownedCleanups.delete(handle);
          detached.resolve();
        }
      });
      ownedCleanups.add(handle);
      return handle;
    },
  };
  const handle = observe(owner, source, () => undefined);
  expect(ownedCleanups.size).toBe(1);

  source.getError = new Error('read failed');
  source.notify();
  await detached.promise;
  expect(ownedCleanups.size).toBe(0);
  await handle[Symbol.asyncDispose]();
});

it('surfaces a synchronous failure while creating the owned drain task', async () => {
  const source = new ControlledReadable(1);
  const disposed = Promise.withResolvers<void>();
  const release = vi.fn<() => void>(disposed.resolve);
  const owner = {
    ...manualOwner(release),
    spawn: () => {
      throw new Error('owner spawn failed');
    },
  } satisfies ObservationOwner;

  expect(() => observe(owner, source, () => {})).toThrow('owner spawn failed');
  expect(source.subscriptionsDisposed).toBe(1);
  await disposed.promise;
  expect(release).toHaveBeenCalledOnce();
});

it('coalesces invalidations behind one live replacement task', async () => {
  const source = new ControlledReadable(0);
  const barrier = Promise.withResolvers<void>();
  const releasing = Promise.withResolvers<void>();
  const delivered = Promise.withResolvers<void>();
  const values: number[] = [];
  const owner = manualOwner(() => {
    releasing.resolve();
    return barrier.promise;
  });
  const spawn = vi.spyOn(owner, 'spawn');
  const observation = observe(owner, source, (value) => {
    values.push(value);
    if (value === 20) delivered.resolve();
  });

  source.value = 1;
  source.notify();
  await releasing.promise;
  for (let value = 2; value <= 20; value++) {
    source.value = value;
    source.notify();
    await Promise.resolve();
  }

  expect(spawn).toHaveBeenCalledOnce();
  barrier.resolve();
  await delivered.promise;
  expect(values).toEqual([0, 20]);
  await observation[Symbol.asyncDispose]();
});

it('joins an ongoing failed child release when the caller closes during replacement', async () => {
  const failure = new Error('child release failed');
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const release = vi.fn<() => Promise<void>>(async () => {
    entered.resolve();
    await resume.promise;
    throw failure;
  });
  const source = new ControlledReadable(1);
  const observer = vi.fn<(value: number) => void>();
  const handle = observe(manualOwner(release), source, observer);
  source.value = 2;
  source.notify();
  await entered.promise;
  const closing = handle[Symbol.asyncDispose]();
  resume.resolve();
  await expect(closing).rejects.toBe(failure);
  expect(release).toHaveBeenCalledOnce();
  expect(source.subscriptionsDisposed).toBe(1);
  expect(observer.mock.calls).toEqual([[1, expect.anything()]]);
});

it.each(['throw', 'async'] as const)(
  'keeps read, cancellation subscription and child errors when a custom disposer fails (%s)',
  async (mode) => {
    const source = new ControlledReadable(1);
    const readFailure = new Error('read failed');
    const listenerFailure = new Error('cancellation listener still active');
    const childFailure = new Error('child release failed');
    const release = vi.fn<() => void>(() => {
      if (mode === 'async') return Promise.reject(listenerFailure);
      throw listenerFailure;
    });
    const base = manualOwner(() => {
      throw childFailure;
    });
    let result!: PromiseLike<unknown>;
    const owner: ObservationOwner = {
      ...base,
      spawn(task) {
        const runner = base.spawn(() =>
          task({
            aborted: false,
            reason: undefined,
            throwIfAborted() {},
            onAbort: () => disposable(release),
          }),
        );
        result = runner.result;
        return runner;
      },
    };
    const handle = observe(owner, source, () => undefined);
    source.getError = readFailure;
    source.notify();
    const protocolFailure = new TypeError('Symbol.dispose must be synchronous');
    await expect(result).rejects.toMatchObject({
      errors: [readFailure, mode === 'throw' ? listenerFailure : protocolFailure, childFailure],
    });
    expect(release).toHaveBeenCalledOnce();
    expect(source.subscriptionsDisposed).toBe(1);
    await expect(handle[Symbol.asyncDispose]()).rejects.toBe(childFailure);
  },
);

it('still releases the child after its drain task fails to close', async () => {
  const failure = new Error('drain teardown failed');
  const released = vi.fn<() => void>();
  const base = manualOwner(released);
  const owner: ObservationOwner = {
    ...base,
    spawn(task) {
      const runner = base.spawn(task);
      return {
        result: runner.result,
        async [Symbol.asyncDispose]() {
          await runner[Symbol.asyncDispose]();
          throw failure;
        },
      };
    },
  };
  const source = new ControlledReadable(1);
  const handle = observe(owner, source, () => undefined);
  await expect(handle[Symbol.asyncDispose]()).rejects.toBe(failure);
  expect(source.subscriptionsDisposed).toBe(1);
  expect(released).toHaveBeenCalledOnce();
});

it('closes local work even when the owner rejects before invoking its callback', async () => {
  const failure = new Error('unregister failed');
  const released = vi.fn<() => void>();
  const source = new ControlledReadable(1);
  const unregister = vi.fn<() => Promise<never>>(async () => {
    throw failure;
  });
  const base = manualOwner(released);
  const cancel = vi.fn<() => void>();
  const handle = observe(
    {
      ...base,
      defer: () => asyncDisposable(unregister),
      spawn(task) {
        const runner = base.spawn(task);
        return {
          result: runner.result,
          async [Symbol.asyncDispose]() {
            cancel();
            await runner[Symbol.asyncDispose]();
          },
        };
      },
    },
    source,
    () => undefined,
  );
  const closing = handle[Symbol.asyncDispose]();
  expect(handle[Symbol.asyncDispose]()).toBe(closing);
  await expect(closing).rejects.toBe(failure);
  expect(source.subscriptionsDisposed).toBe(1);
  expect(cancel).toHaveBeenCalledOnce();
  expect(released).toHaveBeenCalledOnce();
  expect(unregister).toHaveBeenCalledOnce();
});

it('retains independent child and registration failures on one close receipt', async () => {
  const childFailure = new Error('child failed');
  const ownerFailure = new Error('release failed');
  const owner = manualOwner(() => {
    throw childFailure;
  });
  const handle = observe(
    {
      ...owner,
      defer: () =>
        asyncDisposable(() => {
          throw ownerFailure;
        }),
    },
    signal(1)[0],
    () => undefined,
  );
  await expect(handle[Symbol.asyncDispose]()).rejects.toMatchObject({
    errors: [childFailure, ownerFailure],
  });
});

it.each([true, false])(
  "only coalesces the owner's failure when it joins cleanup (joined %s)",
  async (joined) => {
    const failure = new Error('same failure');
    const handle = observe(
      {
        ...manualOwner(() => {
          throw failure;
        }),
        defer(cleanup) {
          return asyncDisposable(async () => {
            if (joined) await cleanup();
            else throw failure;
          });
        },
      },
      signal(1)[0],
      () => undefined,
    );
    const closing = handle[Symbol.asyncDispose]();
    const result = await Promise.resolve(closing).catch((error: unknown) => error);
    expect(result instanceof AggregateError).toBe(!joined);
    const errors = result instanceof AggregateError ? result.errors : [result];
    expect(errors).toHaveLength(joined ? 1 : 2);
    for (const error of errors) expect(error).toBe(failure);
    expect(handle[Symbol.asyncDispose]()).toBe(closing);
  },
);

it('unwinds the initial child and subscription if owner rollback throws', async () => {
  const source = new ControlledReadable(1);
  const failure = new Error('observer failed');
  const ownerFailure = new Error('registration failed');
  const released = Promise.withResolvers<void>();
  const owner = {
    ...manualOwner(released.resolve),
    defer: () =>
      asyncDisposable(() => {
        throw ownerFailure;
      }),
  };
  expect(() =>
    observe(owner, source, () => {
      throw failure;
    }),
  ).toThrow(expect.objectContaining({ errors: [failure, ownerFailure] }));
  expect(source.subscriptionsDisposed).toBe(1);
  await released.promise;
});

it.each(['bridge', 'observe'] as const)(
  'reports every synchronous failure while rolling back %s attachment',
  async (connect) => {
    const readFailure = new Error('read failed');
    const unsubscribeFailure = new Error('unsubscribe failed');
    const registrationFailure = new Error('unregister failed');
    const released = Promise.withResolvers<void>();
    const unsubscribe = vi.fn<() => void>(() => {
      throw unsubscribeFailure;
    });
    const source = {
      get() {
        throw readFailure;
      },
      subscribe: () => disposable(unsubscribe),
    };
    let cleanup!: () => unknown;
    const unregister = vi.fn<() => Promise<never>>(() => {
      throw registrationFailure;
    });
    const owner: ObservationOwner = {
      ...manualOwner(released.resolve),
      defer(dispose) {
        cleanup = dispose;
        return asyncDisposable(unregister);
      },
    };

    expect(() =>
      connect === 'bridge' ? bridge(owner, source) : observe(owner, source, () => {}),
    ).toThrow(
      expect.objectContaining({ errors: [readFailure, unsubscribeFailure, registrationFailure] }),
    );
    expect(unregister).toHaveBeenCalledOnce();
    if (connect === 'observe') await released.promise;
    await expect(Promise.resolve().then(cleanup)).rejects.toBe(unsubscribeFailure);
    expect(unsubscribe).toHaveBeenCalledOnce();
  },
);

it('reports both registration and synchronous rollback failures on observation construction', () => {
  const sourceFailure = new Error('subscribe failed');
  const cleanupFailure = new Error('owner release failed');
  const source = new ControlledReadable(1);
  source.subscribeError = sourceFailure;
  const owner: ObservationOwner = {
    ...manualOwner(),
    defer: () => ({
      [Symbol.asyncDispose]() {
        throw cleanupFailure;
      },
    }),
  };
  expect(() => observe(owner, source, () => undefined)).toThrow(
    expect.objectContaining({ errors: [sourceFailure, cleanupFailure] }),
  );
});

it('runs an observer without handing its caller the internal mutation binding', async () => {
  const owner = manualOwner();
  let receiver: unknown = null;
  const stop = observe(owner, signal(0)[0], function (this: unknown) {
    receiver = this;
  });
  try {
    expect(receiver).toBeUndefined();
  } finally {
    await stop[Symbol.asyncDispose]();
  }
});

it.each(['child', 'read'] as const)(
  'does not invoke a replacement observer after its %s supplier cancels the task',
  async (boundary) => {
    const controller = createCancellation();
    const [input, setInput] = signal(0);
    const seen: number[] = [];
    let released = 0;
    let drained!: Promise<unknown>;
    const base = manualOwner();
    const owner: ObservationOwner = {
      ...base,
      child() {
        if (released && boundary === 'child') controller.abort();
        return manualLifetime(() => {
          released++;
        });
      },
      spawn(task) {
        const result = Promise.resolve(task(controller.signal));
        drained = result;
        return {
          result,
          async [Symbol.asyncDispose]() {
            controller.abort();
            await result;
          },
        };
      },
    };
    const source = {
      get() {
        if (controller.signal.aborted) throw new Error('Read after cancellation');
        if (released && boundary === 'read') controller.abort();
        return input.get();
      },
      subscribe: input.subscribe,
    };
    const handle = observe(owner, source, (value) => seen.push(value));
    try {
      setInput(1);
      await drained;
      expect(seen).toEqual([0]);
    } finally {
      await handle[Symbol.asyncDispose]();
    }
    expect(released).toBe(2);
  },
);

it('joins the same owner release for concurrent and repeated observation shutdown', async () => {
  const failure = new Error('registration release failed');
  const base = manualOwner();
  const entered = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const release = vi.fn<() => Promise<never>>(async () => {
    entered.resolve();
    await finish.promise;
    throw failure;
  });
  const handle = observe(
    {
      ...base,
      defer(dispose) {
        return asyncDisposable(async () => {
          await dispose();
          await release();
        });
      },
    },
    signal(0)[0],
    () => undefined,
  );

  const first = handle[Symbol.asyncDispose]();
  await entered.promise;
  const second = handle[Symbol.asyncDispose]();
  finish.resolve();
  for (const attempt of [first, second]) await expect(attempt).rejects.toBe(failure);
  await expect(handle[Symbol.asyncDispose]()).rejects.toBe(failure);
  expect(release).toHaveBeenCalledOnce();
});

it('does not create a drain after the initial observer closes its owner', async () => {
  const base = manualOwner();
  let stop!: () => unknown;
  let closing!: Promise<unknown>;
  const spawned = vi.fn<() => void>();
  const source = new ControlledReadable(1);
  expect(() =>
    observe(
      {
        ...base,
        spawn(task) {
          spawned();
          return base.spawn(task);
        },
        defer(dispose) {
          stop = dispose;
          return base.defer(dispose);
        },
      },
      source,
      () => {
        closing = Promise.resolve(stop());
      },
    ),
  ).toThrow('Observation is not active');
  await closing;
  expect(spawned).not.toHaveBeenCalled();
  expect(source.subscriptionsDisposed).toBe(1);
});

it('joins a replacement child returned after its factory closes the observation', async () => {
  const originalRelease = vi.fn<() => void>();
  const replacementRelease = vi.fn<() => void>();
  const base = manualOwner(originalRelease);
  const closing = Promise.withResolvers<void>();
  let releaseObservation!: () => unknown;
  let result!: PromiseLike<unknown>;
  let children = 0;
  const [source, setSource] = signal(1);
  const observed: number[] = [];
  const handle = observe(
    {
      ...base,
      defer(dispose) {
        releaseObservation = dispose;
        return base.defer(dispose);
      },
      child(label) {
        if (++children === 1) return base.child(label);
        void Promise.resolve(releaseObservation()).then(() => closing.resolve(), closing.reject);
        return manualLifetime(replacementRelease);
      },
      spawn(task) {
        const runner = base.spawn(task);
        result = runner.result;
        return {
          result,
          async [Symbol.asyncDispose]() {
            await Promise.resolve();
            await runner[Symbol.asyncDispose]();
          },
        };
      },
    },
    source,
    (value) => observed.push(value),
  );
  setSource(2);
  await closing.promise;
  await handle[Symbol.asyncDispose]();
  await expect(Promise.resolve(result)).resolves.toBeUndefined();
  expect(observed).toEqual([1]);
  expect(originalRelease).toHaveBeenCalledOnce();
  expect(replacementRelease).toHaveBeenCalledOnce();
});

it('keeps a terminal observation handle without retaining the external registration', async () => {
  function attach() {
    const base = manualOwner();
    let reference!: WeakRef<AsyncDisposable>;
    const handle = observe(
      {
        ...base,
        defer(dispose) {
          const registration = base.defer(dispose);
          reference = new WeakRef(registration);
          return registration;
        },
      },
      signal(1)[0],
      () => undefined,
    );
    return { handle, reference };
  }
  const { handle, reference } = attach();
  await handle[Symbol.asyncDispose]();
  await expectCollected({ registration: reference });
  await handle[Symbol.asyncDispose]();
});

it('rejects observation in a calculation before capturing any owner or readable methods', () => {
  const owner = manualOwner();
  const source = new ControlledReadable(1);
  const defer = vi.spyOn(owner, 'defer');
  const read = vi.spyOn(source, 'get');
  const subscribe = vi.spyOn(source, 'subscribe');
  const observer = vi.fn<() => void>();
  const derived = computed(() => observe(owner, source, observer));
  expect(() => derived.get()).toThrow('cannot start an observation');
  expect(defer).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
  expect(subscribe).not.toHaveBeenCalled();
  expect(observer).not.toHaveBeenCalled();
});

it.each(['value', 'error'] as const)(
  'starts only the settled observation when its initial %s is superseded inside get',
  async (outcome) => {
    const source = new ControlledReadable(0);
    const seen: number[] = [];
    const release = vi.fn<() => void>();
    const get = vi.fn<() => number>(() => {
      const current = source.value;
      if (current < 5000) {
        source.value++;
        source.notify();
        if (outcome === 'error') throw undefined;
      }
      return current;
    });
    const handle = observe(
      manualOwner(release),
      { get, subscribe: source.subscribe.bind(source) },
      (value) => seen.push(value),
    );
    try {
      expect(seen).toEqual([5000]);
      await setImmediate();
      expect(get).toHaveBeenCalledTimes(5001);
      expect(release).not.toHaveBeenCalled();
    } finally {
      await handle[Symbol.asyncDispose]();
    }
    expect(release).toHaveBeenCalledOnce();
  },
);

it('preserves the live child when a superseded read returns a different value', async () => {
  const source = new ControlledReadable(0);
  const seen: number[] = [];
  const read = Promise.withResolvers<void>();
  const replaced = Promise.withResolvers<void>();
  const release = vi.fn<() => void>();
  const handle = observe(
    manualOwner(release),
    {
      get() {
        const current = source.value;
        if (current === 1) {
          source.value = 0;
          source.notify();
          read.resolve();
        }
        return current;
      },
      subscribe: source.subscribe.bind(source),
    },
    (value) => {
      seen.push(value);
      if (value === 2) replaced.resolve();
    },
  );
  try {
    source.value = 1;
    source.notify();
    await read.promise;
    await setImmediate();
    expect(release).not.toHaveBeenCalled();
    expect(seen).toEqual([0]);
    source.value = 2;
    source.notify();
    await replaced.promise;
    expect(seen).toEqual([0, 2]);
  } finally {
    await handle[Symbol.asyncDispose]();
  }
});

it('consumes notifications during release without a redundant read after replacement', async () => {
  const source = new ControlledReadable(0);
  const get = vi.spyOn(source, 'get');
  const seen: number[] = [];
  const released = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const owner = manualOwner(async () => {
    released.resolve();
    await resume.promise;
  });
  const handle = observe(owner, source, (value) => {
    seen.push(value);
    if (value === 2) started.resolve();
  });
  source.value = 1;
  source.notify();
  await released.promise;
  source.value = 2;
  source.notify();
  resume.resolve();
  await started.promise;
  await setImmediate();
  await handle[Symbol.asyncDispose]();
  expect(seen).toEqual([0, 2]);
  expect(get).toHaveBeenCalledTimes(3);
});
