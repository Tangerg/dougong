import { expect, it, vi } from "vitest";
import { expectCollected } from "../../../tooling/testing/garbage";
import { ControlledReadable } from "../../../tooling/testing/controlled-readable";
import {
  observe,
  bridge,
  signal,
  type ObservationOwner,
  type Readable,
  type AsyncDisposable,
  type Disposable,
} from "../src";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function disposable(dispose: () => void): Disposable {
  return { [Symbol.dispose]: dispose };
}

function asyncDisposable(dispose: () => PromiseLike<void>): AsyncDisposable {
  return { [Symbol.asyncDispose]: dispose };
}

function manualOwner(
  child: AsyncDisposable,
  onLifetime: (label: string) => void = () => undefined,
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
    child: (label) => {
      onLifetime(label);
      return child;
    },
    spawn: (task) => {
      const controller = new AbortController();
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
  const release = async () => {
    await dispose();
  };
  const child: AsyncDisposable = asyncDisposable(release);
  return child;
}

it("keeps the captured Task completion authoritative until observation disposal", async () => {
  const child = asyncDisposable(async () => undefined);
  const baseOwner = manualOwner(child);
  const taskDisposed = vi.fn<() => void>();
  let reads = 0;
  let completion!: PromiseLike<unknown>;
  const owner: ObservationOwner = {
    ...baseOwner,
    spawn(task) {
      const runner = baseOwner.spawn(task);
      completion = runner.result;
      const dispose = () => {
        taskDisposed();
        return runner[Symbol.asyncDispose]();
      };
      return {
        get result() {
          return ++reads === 1 ? runner.result : Promise.resolve();
        },
        [Symbol.asyncDispose]: dispose,
      };
    },
  };
  const observation = observe(owner, signal(0), () => undefined);
  await tick();
  await observation[Symbol.asyncDispose]();
  await completion;

  expect(taskDisposed).toHaveBeenCalledOnce();
  expect(reads).toBe(1);
});

it("drains a Task handed back by a factory that closed the observation", async () => {
  const base = manualOwner(manualLifetime(() => undefined));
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

  observe(owner, signal(1), () => undefined);
  await closing;
  expect(releaseTask).toHaveBeenCalledOnce();
});

it.each(["dispose", "stop"] as const)(
  "rejects asynchronous source unsubscription during %s and still releases the child",
  async (phase) => {
    const releaseChild = vi.fn<() => void>();
    const base = manualOwner(manualLifetime(releaseChild));
    let runnerResult!: PromiseLike<unknown>;
    const owner: ObservationOwner = {
      ...base,
      spawn(task) {
        const runner = base.spawn(task);
        runnerResult = runner.result;
        return runner;
      },
    };
    const readFailure = new Error("source read failed");
    const unsubscription = Promise.withResolvers<void>();
    let failed = false;
    let notify!: () => void;
    const source: Readable<number> = {
      get() {
        if (failed) throw readFailure;
        return 1;
      },
      subscribe(listener) {
        notify = listener;
        return disposable(() => unsubscription.promise);
      },
    };
    const handle = observe(owner, source, () => undefined);
    await Promise.resolve();

    let completion: Promise<unknown>;
    if (phase === "dispose") {
      completion = Promise.resolve(handle[Symbol.asyncDispose]()).catch((error: unknown) => error);
    } else {
      failed = true;
      notify();
      completion = (async () => {
        try {
          await runnerResult;
          return undefined;
        } catch (error) {
          return error;
        }
      })();
    }
    await tick();
    try {
      expect(releaseChild).toHaveBeenCalledOnce();
    } finally {
      unsubscription.reject(new Error("async unsubscription failed"));
    }
    const failure = await completion;
    expect(failure).toBeInstanceOf(phase === "dispose" ? TypeError : AggregateError);
    const errors = phase === "dispose" ? [failure] : (failure as AggregateError).errors;
    expect(errors).toEqual([
      ...(phase === "stop" ? [readFailure] : []),
      new TypeError("Readable subscriptions must dispose synchronously"),
    ]);
    await expect(handle[Symbol.asyncDispose]()).rejects.toBe(errors.at(-1));
  },
);

it.each([undefined, new Error("late subscription disposal failed")])(
  "releases a subscription returned after observation disposal has already started (%s)",
  async (failure) => {
    const base = manualOwner(manualLifetime(() => undefined));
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
    expect(() => observe(owner, source, observer)).toThrow("Observation is not active");
    const result = await Promise.resolve(disposal).catch((error: unknown) => error);
    expect(result).toBe(failure);
    expect(release).toHaveBeenCalledOnce();
    expect(observer).not.toHaveBeenCalled();
  },
);

it("validates its public protocols before creating work", async () => {
  const unusedOwner = {} as ObservationOwner;
  expect(() => observe(unusedOwner, undefined as never, () => {})).toThrow(
    "observe() expects a readable source",
  );

  const source: Readable<number> = {
    get: () => 1,
    subscribe: () => disposable(() => undefined),
  };
  expect(() => observe(unusedOwner, source, undefined as never)).toThrow(
    "Observer must be a function",
  );
  expect(() => observe(unusedOwner, source, () => {})).toThrow(
    "observe() expects an observation owner",
  );
  expect(() =>
    observe(
      {
        defer: () => ({}) as unknown as AsyncDisposable,
        child: (_label) => manualLifetime(() => undefined),
        spawn: () => {
          throw new Error("Unexpected background task");
        },
      },
      source,
      () => {},
    ),
  ).toThrow("ObservationOwner.defer() must return an AsyncDisposable");
  expect(() =>
    observe(
      {
        defer: (dispose) =>
          asyncDisposable(async () => {
            await dispose();
          }),
        child: (_label) => ({ dispose() {} }) as unknown as AsyncDisposable,
        spawn: () => {
          throw new Error("Unexpected background task");
        },
      },
      source,
      () => {},
    ),
  ).toThrow("ObservationOwner.child() must return an AsyncDisposable");

  const owner = manualOwner(
    manualLifetime(() => {
      throw new Error("rollback failed");
    }),
  );
  expect(() =>
    observe(owner, { get: () => 1, subscribe: () => ({}) as Disposable }, () => {}),
  ).toThrow("Readable.subscribe() must return a Disposable");
  const malformedResult: Record<string, unknown> = {};
  // oxlint-disable-next-line unicorn/no-thenable -- Deliberately exercise the runtime protocol guard.
  malformedResult["then"] = true;
  const malformedTaskOwner = {
    defer: (dispose: () => void | PromiseLike<void>) =>
      asyncDisposable(async () => {
        await dispose();
      }),
    child: (_label: string) => manualLifetime(() => undefined),
    spawn: () => ({ dispose() {}, result: malformedResult }),
  } as unknown as ObservationOwner;
  expect(() => observe(malformedTaskOwner, source, () => {})).toThrow(
    "ObservationOwner.spawn() must return an ObservationTask",
  );
  await tick();
});

it("aggregates failures from the source and current lifetime during disposal", async () => {
  const subscriptionFailure = new Error("subscription cleanup failed");
  const lifetimeFailure = new Error("lifetime cleanup failed");
  const owner = manualOwner(
    manualLifetime(() => {
      throw lifetimeFailure;
    }),
  );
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

it("creates owned child lifetimes under one semantic label", async () => {
  const labels: string[] = [];
  const source = new ControlledReadable(1);
  const observation = observe(
    manualOwner(
      manualLifetime(() => undefined),
      (label) => labels.push(label),
    ),
    source,
    () => undefined,
  );

  expect(labels).toEqual(["observation"]);
  await observation[Symbol.asyncDispose]();
});

it("detaches its owner cleanup after stopping", async () => {
  const source = new ControlledReadable(1);
  const ownedCleanups = new Set<AsyncDisposable>();
  const base = manualOwner(manualLifetime(() => undefined));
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
        }
      });
      ownedCleanups.add(handle);
      return handle;
    },
  };
  const handle = observe(owner, source, () => undefined);
  expect(ownedCleanups.size).toBe(1);

  source.getError = new Error("read failed");
  source.notify();
  await vi.waitFor(() => expect(ownedCleanups.size).toBe(0));
  await handle[Symbol.asyncDispose]();
});

it("surfaces a synchronous failure while creating the owned drain task", async () => {
  const source = new ControlledReadable(1);
  let childDisposed = false;
  const owner = {
    ...manualOwner(
      manualLifetime(() => {
        childDisposed = true;
      }),
    ),
    spawn: () => {
      throw new Error("owner spawn failed");
    },
  } satisfies ObservationOwner;

  expect(() => observe(owner, source, () => {})).toThrow("owner spawn failed");
  expect(source.subscriptionsDisposed).toBe(1);
  await tick();
  expect(childDisposed).toBe(true);
});

it("coalesces invalidations behind one live replacement task", async () => {
  const source = new ControlledReadable(0);
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  const releasing = Promise.withResolvers<void>();
  const delivered = Promise.withResolvers<void>();
  let childIndex = 0;
  let spawnCount = 0;
  const values: number[] = [];
  const owner: ObservationOwner = {
    defer(dispose) {
      let active = true;
      return asyncDisposable(async () => {
        if (!active) return;
        active = false;
        await dispose();
      });
    },
    child(_label: string) {
      const index = childIndex++;
      return manualLifetime(() => {
        if (index !== 0) return undefined;
        releasing.resolve();
        return barrier;
      });
    },
    spawn(task) {
      spawnCount++;
      const controller = new AbortController();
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

  expect(spawnCount).toBe(1);
  release();
  await delivered.promise;
  expect(values).toEqual([0, 20]);
  await observation[Symbol.asyncDispose]();
});

it("binds a single Readable subscription and read protocol to its release", async () => {
  const owner = manualOwner(manualLifetime(() => undefined));
  const seen: number[] = [];
  let notify!: () => void;
  let value = 1;
  let reads = 0;
  let subscribes = 0;
  let disposers = 0;
  const released = vi.fn<() => void>();
  const readable: Readable<number> = {
    get get() {
      if (++reads !== 1) throw new Error("read protocol changed");
      return () => value;
    },
    get subscribe() {
      if (++subscribes !== 1) throw new Error("subscribe protocol changed");
      return (listener: () => void) => {
        notify = listener;
        return {
          get [Symbol.dispose]() {
            if (++disposers !== 1) throw new Error("release protocol changed");
            return released;
          },
        };
      };
    },
  };
  const observation = observe(owner, readable, (next) => seen.push(next));
  value = 2;
  notify();
  await tick();
  await observation[Symbol.asyncDispose]();
  expect(seen).toEqual([1, 2]);
  expect(released).toHaveBeenCalledOnce();
});

it("joins an ongoing failed child release when the caller closes during replacement", async () => {
  const failure = new Error("child release failed");
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const release = vi.fn<() => Promise<void>>(async () => {
    entered.resolve();
    await resume.promise;
    throw failure;
  });
  const source = new ControlledReadable(1);
  const observer = vi.fn<(value: number) => void>();
  const handle = observe(manualOwner(manualLifetime(release)), source, observer);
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

it("still releases the child after its drain task fails to close", async () => {
  const failure = new Error("drain teardown failed");
  const released = vi.fn<() => void>();
  const base = manualOwner(manualLifetime(released));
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

it("reports both registration and synchronous rollback failures on observation construction", () => {
  const sourceFailure = new Error("subscribe failed");
  const cleanupFailure = new Error("owner release failed");
  const source = new ControlledReadable(1);
  source.subscribeError = sourceFailure;
  const owner: ObservationOwner = {
    ...manualOwner(manualLifetime(() => undefined)),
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

it("runs an observer without handing its caller the internal mutation binding", async () => {
  const owner = manualOwner(manualLifetime(() => undefined));
  let receiver: unknown = null;
  const stop = observe(owner, signal(0), function (this: unknown) {
    receiver = this;
  });
  try {
    expect(receiver).toBeUndefined();
  } finally {
    await stop[Symbol.asyncDispose]();
  }
});

it.each(["invalid", "throwing"] as const)(
  "releases a returned drain Task even if its result is %s",
  async (kind) => {
    const fail = new Error("result getter failed");
    const releases: string[] = [];
    const source = new ControlledReadable(0);
    const owner: ObservationOwner = {
      ...manualOwner(
        manualLifetime(() => {
          releases.push("child");
        }),
      ),
      spawn() {
        return {
          get result(): PromiseLike<unknown> {
            if (kind === "throwing") throw fail;
            return null as unknown as PromiseLike<unknown>;
          },
          async [Symbol.asyncDispose]() {
            releases.push("runner");
          },
        };
      },
    };
    expect(() => observe(owner, source, () => undefined)).toThrow(
      kind === "throwing" ? fail : "must return an ObservationTask",
    );
    await tick();
    expect(source.subscriptionsDisposed).toBe(1);
    expect(releases).toEqual(["runner", "child"]);
  },
);

it("uses the accepted release methods for the observation registration, drain and child", async () => {
  const released: string[] = [];
  const child = manualLifetime(() => {
    released.push("child");
  });
  const base = manualOwner(child);
  let registration!: AsyncDisposable, runner!: AsyncDisposable;
  const owner: ObservationOwner = {
    ...base,
    defer(dispose) {
      registration = {
        async [Symbol.asyncDispose]() {
          released.push("registration");
          await dispose();
        },
      };
      return registration;
    },
    spawn(task) {
      const actual = base.spawn(task);
      const handle = {
        result: actual.result,
        async [Symbol.asyncDispose]() {
          released.push("runner");
          await actual[Symbol.asyncDispose]();
        },
      };
      runner = handle;
      return handle;
    },
  };
  const observation = observe(owner, signal(1), () => undefined);
  for (const handle of [child, runner, registration]) {
    Object.defineProperty(handle, Symbol.asyncDispose, {
      value() {
        throw new Error("replacement must not run");
      },
    });
  }
  await observation[Symbol.asyncDispose]();
  expect(released).toEqual(["registration", "runner", "child"]);
});

it.each(["bridge", "observe"] as const)(
  "invokes the captured %s methods even when the callable shadows bind or call",
  async (adapter) => {
    const base = manualOwner(manualLifetime(() => undefined));
    const source = new ControlledReadable(5);
    function decorated<Callback extends (...parameters: never[]) => unknown>(
      callback: Callback,
    ): Callback {
      return Object.assign(callback, { bind: null, call: null });
    }
    const owner: ObservationOwner = {
      child: decorated((label) => base.child(label)),
      spawn: decorated(base.spawn),
      defer: decorated((release) => {
        const cleanup = base.defer(release);
        return { [Symbol.asyncDispose]: decorated(() => cleanup[Symbol.asyncDispose]()) };
      }),
    };
    const readable = {
      get: decorated(source.get.bind(source)),
      subscribe: decorated(source.subscribe.bind(source)),
    };
    const seen: number[] = [];
    if (adapter === "observe") {
      const handle = observe(owner, readable, (value) => seen.push(value));
      await handle[Symbol.asyncDispose]();
    } else {
      const local = bridge(owner, readable);
      seen.push(local.get());
    }
    expect(seen).toEqual([5]);
  },
);

it.each([false, true])(
  "obeys the task controller when owner signal properties contradict native state (already aborted: %s)",
  async (alreadyAborted) => {
    const controller = new AbortController();
    const parent = controller.signal;
    parent.addEventListener("abort", (event) => event.stopImmediatePropagation());
    if (alreadyAborted) controller.abort("finished before attachment");
    const foreignMethod = vi.fn<() => never>(() => {
      throw new Error("signal method overridden by supplier");
    });
    Object.defineProperties(parent, {
      aborted: { value: !alreadyAborted },
      reason: { value: "forged reason" },
      addEventListener: { value: foreignMethod },
      removeEventListener: { value: foreignMethod },
    });
    let finished = false;
    const owner: ObservationOwner = {
      ...manualOwner(manualLifetime(() => undefined)),
      spawn(task) {
        const result = Promise.resolve(task(parent)).finally(() => {
          finished = true;
        });
        return {
          result,
          async [Symbol.asyncDispose]() {
            await result;
          },
        };
      },
    };
    const source = new ControlledReadable(1);
    const seen: number[] = [];
    const observation = observe(owner, source, (value) => seen.push(value));
    try {
      parent.dispatchEvent(new Event("abort"));
      source.value = 2;
      source.notify();
      await tick();
      expect(finished).toBe(alreadyAborted);
      expect(seen).toEqual(alreadyAborted ? [1] : [1, 2]);
      controller.abort("real shutdown");
      await tick();
      expect(finished).toBe(true);
    } finally {
      await observation[Symbol.asyncDispose]();
    }
    expect(source.subscriptionsDisposed).toBe(1);
    expect(foreignMethod).not.toHaveBeenCalled();
  },
);

it.each(["child", "read"] as const)(
  "does not invoke a replacement observer after its %s supplier cancels the task",
  async (boundary) => {
    const controller = new AbortController();
    const input = signal(0);
    const seen: number[] = [];
    let released = 0;
    let drained!: Promise<unknown>;
    const base = manualOwner(manualLifetime(() => undefined));
    const owner: ObservationOwner = {
      ...base,
      child() {
        if (released && boundary === "child") controller.abort();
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
        if (controller.signal.aborted) throw new Error("Read after cancellation");
        if (released && boundary === "read") controller.abort();
        return input.get();
      },
      subscribe: input.subscribe,
    };
    const handle = observe(owner, source, (value) => seen.push(value));
    try {
      input.set(1);
      await drained;
      expect(seen).toEqual([0]);
    } finally {
      await handle[Symbol.asyncDispose]();
    }
    expect(released).toBe(2);
  },
);

it("joins the same owner release for concurrent and repeated observation shutdown", async () => {
  const failure = new Error("registration release failed");
  const base = manualOwner(manualLifetime(() => undefined));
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
    signal(0),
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

it("does not create a drain after the initial observer closes its owner", async () => {
  const base = manualOwner(manualLifetime(() => undefined));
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
  ).toThrow("Observation is not active");
  await closing;
  expect(spawned).not.toHaveBeenCalled();
  expect(source.subscriptionsDisposed).toBe(1);
});

it("keeps a terminal observation handle without retaining the external registration", async () => {
  function attach() {
    const base = manualOwner(manualLifetime(() => undefined));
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
      signal(1),
      () => undefined,
    );
    return { handle, reference };
  }
  const { handle, reference } = attach();
  await handle[Symbol.asyncDispose]();
  await expectCollected({ registration: reference });
  await handle[Symbol.asyncDispose]();
});
