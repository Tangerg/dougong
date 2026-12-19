import { setImmediate } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";
import { expectCollected } from "../../../shared/test-support/garbage";
import { ControlledReadable } from "../../../shared/test-support/controlled-readable";
import { bridge, batch, computed, signal, type BridgeOwner, type Readable } from "../src";

class Owner implements BridgeOwner, AsyncDisposable {
  readonly #releases: Array<() => unknown> = [];

  defer(release: () => unknown): AsyncDisposable {
    this.#releases.push(release);
    return {
      [Symbol.asyncDispose]: async () => {
        await release();
      },
    };
  }

  async [Symbol.asyncDispose]() {
    for (const release of this.#releases.splice(0).reverse()) await release();
  }
}

describe("Readable bridge", () => {
  it.each(["defer", "subscribe"])(
    "rejects an asynchronous %s handle without leaking its rejection",
    async (operation) => {
      await using owner = new Owner();
      const late = () => Promise.reject(new Error("late registration failure")) as never;
      const get = vi.fn<() => number>();
      const subscribe = vi.fn<Readable<number>["subscribe"]>(late);
      expect(() =>
        bridge(operation === "defer" ? { defer: late } : owner, { get, subscribe }),
      ).toThrow(
        operation === "defer"
          ? "BridgeOwner.defer() must return an AsyncDisposable"
          : "Readable.subscribe() must return a Disposable",
      );
      expect(subscribe).toHaveBeenCalledTimes(operation === "defer" ? 0 : 1);
      expect(get).not.toHaveBeenCalled();
    },
  );

  it.each(["defer", "subscribe"])(
    "releases a late %s handle using the protocol of the failed registration",
    async (operation) => {
      await using owner = new Owner();
      const pending = Promise.withResolvers<Disposable & AsyncDisposable>();
      const late = () => pending.promise as never;
      const released: string[] = [];
      expect(() =>
        bridge(operation === "defer" ? { defer: late } : owner, { get: () => 1, subscribe: late }),
      ).toThrow(TypeError);
      pending.resolve({
        [Symbol.dispose]() {
          released.push("subscribe");
        },
        async [Symbol.asyncDispose]() {
          released.push("defer");
        },
      });
      await pending.promise;
      expect(released).toEqual([operation]);
    },
  );

  it("reports a subscription whose synchronous disposer returns a Promise", async () => {
    const owner = new Owner();
    bridge(owner, {
      get: () => 1,
      subscribe: () => ({ [Symbol.dispose]: () => Promise.reject(new Error("late release")) }),
    });
    await expect(owner[Symbol.asyncDispose]()).rejects.toThrow(
      "Symbol.dispose must be synchronous",
    );
  });

  it("tracks a signal created by an independently loaded reactive copy", async () => {
    vi.resetModules();
    const foreign = await import("../src/signals");
    const [source, setSource] = foreign.signal(1);
    const owner = new Owner();
    const local = bridge(owner, source);
    const derived = computed(() => local.get() * 2);
    expect(derived.get()).toBe(2);
    setSource(2);
    expect(derived.get()).toBe(4);
    await owner[Symbol.asyncDispose]();
    expect(() => local.get()).toThrow("disposed");
    expect(() => derived.get()).toThrow("disposed");
  });

  it("uses only the subscription's disposal protocol and rejects terminal access", async () => {
    const [signalSource, setSignalSource] = signal({ id: "a" });
    const disposed = vi.fn<() => void>();
    let sourceSubscription!: Disposable;
    const source: Readable<{ id: string }> = {
      get: signalSource.get,
      subscribe(listener) {
        const inner = signalSource.subscribe(listener);
        sourceSubscription = Object.assign(Promise.resolve(), {
          [Symbol.dispose]() {
            expect(this).toBe(sourceSubscription);
            disposed();
            inner[Symbol.dispose]();
          },
        });
        return sourceSubscription;
      },
    };
    const owner = new Owner();
    const local = bridge(owner, source);
    expect(local.get()).toBe(signalSource.get());
    expect("set" in local).toBe(false);
    const changed = vi.fn<() => void>();
    const subscription = local.subscribe(changed);
    expect(changed).not.toHaveBeenCalled();
    setSignalSource({ id: "b" });
    expect(changed).toHaveBeenCalledOnce();
    subscription[Symbol.dispose]();
    subscription[Symbol.dispose]();
    sourceSubscription[Symbol.dispose] = () => undefined;
    await owner[Symbol.asyncDispose]();
    await owner[Symbol.asyncDispose]();
    setSignalSource({ id: "c" });
    expect(changed).toHaveBeenCalledOnce();
    expect(disposed).toHaveBeenCalledOnce();
    expect(() => local.subscribe(() => undefined)).toThrow("disposed");
  });

  it("captures a value changed while subscribe attaches without replaying to callers", async () => {
    let value = 1;
    const owner = new Owner();
    const local = bridge(owner, {
      get: () => value,
      subscribe() {
        value = 2;
        return { [Symbol.dispose]() {} };
      },
    });
    const changed = vi.fn<() => void>();
    local.subscribe(changed);
    expect(local.get()).toBe(2);
    expect(changed).not.toHaveBeenCalled();
    await owner[Symbol.asyncDispose]();
    expect(changed).toHaveBeenCalledOnce();
  });

  it("does not notify for equal source values", async () => {
    let notify!: () => void;
    const owner = new Owner();
    const local = bridge(owner, {
      get: () => 1,
      subscribe(listener) {
        notify = listener;
        return { [Symbol.dispose]() {} };
      },
    });
    const changed = vi.fn<() => void>();
    local.subscribe(changed);
    notify();
    expect(changed).not.toHaveBeenCalled();
    await owner[Symbol.asyncDispose]();
  });

  it("releases a subscription returned after reentrant owner disposal", () => {
    let release!: () => unknown;
    const owner = {
      defer(cleanup: () => unknown) {
        release = cleanup;
        return { async [Symbol.asyncDispose]() {} };
      },
    };
    const disposed = vi.fn<() => void>();
    expect(() =>
      bridge(owner, {
        get: () => 1,
        subscribe() {
          release();
          return { [Symbol.dispose]: disposed };
        },
      }),
    ).toThrow("disposed");
    expect(disposed).toHaveBeenCalledOnce();
  });

  it("reports disposal failures while clearing the value and observers", async () => {
    const failure = new Error("cannot unsubscribe");
    async function closeBridge() {
      const owner = new Owner();
      const source = new ControlledReadable("value");
      const local = bridge(owner, {
        get: () => source.get(),
        subscribe(listener) {
          const subscription = source.subscribe(listener);
          return {
            [Symbol.dispose]() {
              subscription[Symbol.dispose]();
              throw failure;
            },
          };
        },
      });
      await expect(owner[Symbol.asyncDispose]()).rejects.toBe(failure);
      expect(source.subscriptionsDisposed).toBe(1);
      return { local, source: new WeakRef(source) };
    }
    const { local, source } = await closeBridge();
    await expectCollected({ source });
    expect(() => local.get()).toThrow("disposed");
  });

  it("aggregates notification and subscription disposal errors", async () => {
    const owner = new Owner();
    const local = bridge(owner, {
      get: () => "value",
      subscribe: () => ({
        [Symbol.dispose]() {
          throw new Error("release");
        },
      }),
    });
    local.subscribe(() => {
      throw new Error("observer");
    });
    await expect(owner[Symbol.asyncDispose]()).rejects.toThrow(AggregateError);
  });

  it("cleans a subscription when the post-attachment read fails", () => {
    const disposed = vi.fn<() => void>();
    expect(() =>
      bridge(new Owner(), {
        get() {
          throw new Error("read failed");
        },
        subscribe: () => ({ [Symbol.dispose]: disposed }),
      }),
    ).toThrow("read failed");
    expect(disposed).toHaveBeenCalledOnce();
  });
  it("validates owner and readable protocols before subscribing", () => {
    expect(() => bridge(undefined as never, signal(0)[0])).toThrow("resource owner");
    expect(() => bridge(new Owner(), undefined as never)).toThrow("readable source");
    expect(() => bridge(new Owner(), { get: () => 0 } as never)).toThrow("readable source");
    expect(() => bridge({ defer: () => ({}) } as never, signal(0)[0])).toThrow("AsyncDisposable");
    expect(() => bridge(new Owner(), { get: () => 0, subscribe: () => ({}) } as never)).toThrow(
      "Disposable",
    );
  });

  it("does not subscribe after an owner closes during registration", () => {
    const subscribe = vi.fn<Readable<number>["subscribe"]>();
    expect(() =>
      bridge(
        {
          defer(release) {
            release();
            return { async [Symbol.asyncDispose]() {} };
          },
        },
        { get: () => 0, subscribe },
      ),
    ).toThrow("disposed");
    expect(subscribe).not.toHaveBeenCalled();
  });

  it("ignores late source notifications after revocation", async () => {
    const owner = new Owner();
    let notify!: () => void;
    let reads = 0;
    bridge(owner, {
      get() {
        reads++;
        return 1;
      },
      subscribe(listener) {
        notify = listener;
        return { [Symbol.dispose]() {} };
      },
    });
    await owner[Symbol.asyncDispose]();
    const before = reads;
    notify();
    expect(reads).toBe(before);
  });

  it("preserves both attachment and cleanup failures", async () => {
    const owner = new Owner();
    const readFailure = new Error("read");
    const releaseFailure = new Error("release");
    expect(() =>
      bridge(owner, {
        get() {
          throw readFailure;
        },
        subscribe: () => ({
          [Symbol.dispose]() {
            throw releaseFailure;
          },
        }),
      }),
    ).toThrow(expect.objectContaining({ errors: [readFailure, releaseFailure] }));
    await expect(owner[Symbol.asyncDispose]()).rejects.toBe(releaseFailure);
  });
});

it("cannot revive the last bridge value if a foreign read revokes its owner", () => {
  let close!: () => unknown;
  let notify!: () => void;
  let revoking = false;
  const released = vi.fn<() => void>();
  const local = bridge(
    {
      defer(callback) {
        close = callback;
        return {
          async [Symbol.asyncDispose]() {
            await callback();
          },
        };
      },
    },
    {
      get() {
        if (revoking) close();
        return 5;
      },
      subscribe(listener) {
        notify = listener;
        return { [Symbol.dispose]: released };
      },
    },
  );
  revoking = true;
  notify();
  expect(() => local.get()).toThrow("disposed");
  expect(released).toHaveBeenCalledOnce();
});

it("keeps a failed late subscription release in the owner completion during reentrant attachment", async () => {
  const error = new Error("late unsubscribe failed");
  let stop!: () => unknown;
  let finishing!: Promise<unknown>;
  const release = vi.fn<() => never>(() => {
    throw error;
  });
  const owner: BridgeOwner = {
    defer(callback) {
      stop = callback;
      return {
        async [Symbol.asyncDispose]() {
          await callback();
        },
      };
    },
  };
  expect(() =>
    bridge(owner, {
      get: () => 1,
      subscribe() {
        finishing = Promise.resolve(stop());
        return { [Symbol.dispose]: release };
      },
    }),
  ).toThrow(AggregateError);
  await expect(finishing).rejects.toBe(error);
  expect(release).toHaveBeenCalledOnce();
});

it("refuses to return an already revoked bridge when the post-attachment read closes its owner", async () => {
  let revoke!: () => unknown;
  let closing!: Promise<unknown>;
  let attached = false;
  const released = vi.fn<() => void>();
  const owner: BridgeOwner = {
    defer(callback) {
      revoke = callback;
      return {
        async [Symbol.asyncDispose]() {
          await callback();
        },
      };
    },
  };
  expect(() =>
    bridge(owner, {
      get() {
        if (attached) closing = Promise.resolve(revoke());
        return 1;
      },
      subscribe() {
        attached = true;
        return { [Symbol.dispose]: released };
      },
    }),
  ).toThrow("Readable bridge has been disposed");
  await closing;
  expect(released).toHaveBeenCalledOnce();
});

it.each([0, 2])(
  "does not let a superseded foreign read overwrite a nested value of %s",
  async (latest) => {
    const owner = new Owner();
    let value = 0;
    let notify!: () => void;
    let nested = false;
    const local = bridge(owner, {
      get() {
        const captured = value;
        if (nested) {
          nested = false;
          value = latest;
          notify();
        }
        return captured;
      },
      subscribe(listener) {
        notify = listener;
        return { [Symbol.dispose]() {} };
      },
    });
    const observed: number[] = [];
    const subscription = local.subscribe(() => observed.push(local.get()));
    value = 1;
    nested = true;
    notify();
    expect(local.get()).toBe(latest);
    expect(observed).toEqual(latest === 0 ? [] : [2]);
    subscription[Symbol.dispose]();
    await owner[Symbol.asyncDispose]();
  },
);

it.each([
  { reentrant: false, enclosingBatch: false },
  { reentrant: true, enclosingBatch: false },
  { reentrant: true, enclosingBatch: true },
])(
  "propagates subscriber failures with reentrancy $reentrant and enclosing batch $enclosingBatch",
  async ({ reentrant, enclosingBatch }) => {
    const owner = new Owner();
    let value = 0;
    let notify!: () => void;
    let nested = false;
    const local = bridge(owner, {
      get() {
        const captured = value;
        if (nested) {
          nested = false;
          value = 2;
          notify();
        }
        return captured;
      },
      subscribe(listener) {
        notify = listener;
        return { [Symbol.dispose]() {} };
      },
    });
    const failures = [new Error("first subscriber"), new Error("second subscriber")];
    const observed: number[] = [];
    const subscriptions = failures.map((failure) =>
      local.subscribe(() => {
        observed.push(local.get());
        throw failure;
      }),
    );
    value = 1;
    nested = reentrant;
    const publish = () => {
      if (!enclosingBatch) return notify();
      batch(() => {
        notify();
        expect(observed).toEqual([]);
      });
    };
    expect(publish).toThrow(expect.objectContaining({ errors: failures }));
    expect(local.get()).toBe(reentrant ? 2 : 1);
    expect(observed).toEqual(reentrant ? [2, 2] : [1, 1]);
    for (const subscription of subscriptions) subscription[Symbol.dispose]();
    await owner[Symbol.asyncDispose]();
  },
);

it("does not replace a newer value with an obsolete getter failure", async () => {
  const owner = new Owner();
  let value = 0;
  let notify!: () => void;
  let nested = false;
  const obsoleteFailure = new Error("obsolete source read");
  const subscriberFailure = new Error("subscriber");
  const local = bridge(owner, {
    get() {
      if (nested) {
        nested = false;
        value = 2;
        notify();
        throw obsoleteFailure;
      }
      return value;
    },
    subscribe(listener) {
      notify = listener;
      return { [Symbol.dispose]() {} };
    },
  });
  const subscription = local.subscribe(() => {
    expect(local.get()).toBe(2);
    throw subscriberFailure;
  });
  nested = true;
  expect(notify).toThrow(subscriberFailure);
  expect(local.get()).toBe(2);
  subscription[Symbol.dispose]();
  await owner[Symbol.asyncDispose]();
});

it.each(["native", "structural"] as const)(
  "rejects a %s asynchronous subscriber result after a reentrant foreign read",
  async (protocol) => {
    const owner = new Owner();
    let notify!: () => void;
    let nested = false;
    let value = 0;
    const local = bridge(owner, {
      get() {
        const captured = value;
        if (nested) {
          nested = false;
          value = 2;
          notify();
        }
        return captured;
      },
      subscribe(listener) {
        notify = listener;
        return { [Symbol.dispose]() {} };
      },
    });
    const failure = new Error("asynchronous subscriber");
    const then = vi.fn<(_resolve: (value: void) => void, reject: (error: unknown) => void) => void>(
      (_resolve, reject) => reject(failure),
    );
    // oxlint-disable-next-line unicorn/no-thenable -- The regression must cross the structural asynchronous result boundary.
    const structural = { then };
    const subscriber: () => void = () =>
      protocol === "native" ? Promise.reject(failure) : structural;
    const subscription = local.subscribe(subscriber);
    nested = true;
    expect(notify).toThrow("Signal subscribers must be synchronous");
    expect(local.get()).toBe(2);
    await setImmediate();
    expect(then).toHaveBeenCalledTimes(protocol === "structural" ? 1 : 0);
    subscription[Symbol.dispose]();
    await owner[Symbol.asyncDispose]();
  },
);

it("delivers terminal subscriber failures after a foreign getter revokes its owner", () => {
  let close!: () => unknown;
  let notify!: () => void;
  let closing = false;
  const release = vi.fn<() => void>();
  const local = bridge(
    {
      defer(dispose) {
        close = dispose;
        return {
          async [Symbol.asyncDispose]() {
            await dispose();
          },
        };
      },
    },
    {
      get() {
        if (closing) close();
        return 1;
      },
      subscribe(listener) {
        notify = listener;
        return { [Symbol.dispose]: release };
      },
    },
  );
  const failure = new Error("terminal subscriber");
  const subscriber = vi.fn<() => never>(() => {
    expect(() => local.get()).toThrow("disposed");
    throw failure;
  });
  local.subscribe(subscriber);
  closing = true;
  expect(notify).toThrow(failure);
  expect(release).toHaveBeenCalledOnce();
  expect(subscriber).toHaveBeenCalledOnce();
  notify();
  close();
  expect(subscriber).toHaveBeenCalledOnce();
  expect(release).toHaveBeenCalledOnce();
});

it("projects a source read failure and notifies recovery even when the recovered value is unchanged", async () => {
  const [revision, setRevision] = signal(0);
  const failure = new Error("unavailable");
  const source = computed(() => {
    if (revision.get() === 1) throw failure;
    return "ready";
  });
  const owner = new Owner();
  const local = bridge(owner, source);
  const rendered = computed(() => {
    try {
      return local.get();
    } catch (error) {
      return error;
    }
  });
  const seen: unknown[] = [];
  using subscription = rendered.subscribe(() => {
    seen.push(rendered.get());
  });
  setRevision(1);
  expect(() => local.get()).toThrow(failure);
  setRevision(2);
  expect(seen).toEqual([failure, "ready"]);
  subscription[Symbol.dispose]();
  await owner[Symbol.asyncDispose]();
});

it.each(["batch", "subscriber"] as const)(
  "delivers terminal invalidation once during a %s and permits explicit withdrawal",
  (boundary) => {
    let close!: () => unknown;
    const local = bridge(
      {
        defer(dispose) {
          close = dispose;
          return {
            async [Symbol.asyncDispose]() {
              await dispose();
            },
          };
        },
      },
      signal(1)[0],
    );
    const notified = vi.fn<() => void>(() => expect(() => local.get()).toThrow("disposed"));
    const withdrawn = vi.fn<() => void>();
    local.subscribe(notified);
    const subscription = local.subscribe(withdrawn);
    const stop = () => {
      close();
      subscription[Symbol.dispose]();
    };
    if (boundary === "batch") batch(stop);
    else {
      const [trigger, setTrigger] = signal(false);
      using _subscription = trigger.subscribe(stop);
      setTrigger(true);
    }
    expect(notified).toHaveBeenCalledTimes(1);
    expect(withdrawn).not.toHaveBeenCalled();
  },
);

it("detaches computed dependants even while the application retains a terminal bridge", async () => {
  const owner = new Owner();
  const local = bridge(owner, signal(1)[0]);
  function attach() {
    const dependant = computed(() => local.get());
    const observer = () => {};
    dependant.subscribe(observer);
    return new WeakRef(observer);
  }
  const observer = attach();
  await owner[Symbol.asyncDispose]();
  await expectCollected({ observer });
  expect(() => local.get()).toThrow("disposed");
});

it("attaches once after subscription, including when a batch creates the bridge", async () => {
  const owner = new Owner();
  let subscribed = false;
  const get = vi.fn<() => number>(() => {
    expect(subscribed).toBe(true);
    return 42;
  });
  const local = batch(() => {
    const local = bridge(owner, {
      get,
      subscribe(listener) {
        subscribed = true;
        listener();
        return { [Symbol.dispose]() {} };
      },
    });
    expect(local.get()).toBe(42);
    return local;
  });
  expect(local.get()).toBe(42);
  expect(get).toHaveBeenCalledOnce();
  await owner[Symbol.asyncDispose]();
});

it("coalesces foreign snapshots and revokes a pending projection immediately", () => {
  let value = 0;
  let notify!: () => void;
  let close!: () => unknown;
  const local = bridge(
    {
      defer(cleanup) {
        close = cleanup;
        return {
          async [Symbol.asyncDispose]() {
            await cleanup();
          },
        };
      },
    },
    {
      get: () => value,
      subscribe(listener) {
        notify = listener;
        return { [Symbol.dispose]() {} };
      },
    },
  );
  const observed = computed(() => local.get());
  const changed = vi.fn<() => void>();
  using _subscription = local.subscribe(changed);
  expect(observed.get()).toBe(0);
  batch(() => {
    value = 1;
    notify();
    expect(local.get()).toBe(0);
    value = 0;
    notify();
  });
  expect(changed).not.toHaveBeenCalled();
  batch(() => {
    value = 2;
    notify();
    close();
    expect(() => local.get()).toThrow("disposed");
    expect(() => observed.get()).toThrow("disposed");
  });
  expect(changed).toHaveBeenCalledOnce();
  expect(() => local.get()).toThrow("disposed");
});

it("rejects bridge construction in a calculation before touching the owner or source", () => {
  const defer = vi.fn<BridgeOwner["defer"]>();
  const get = vi.fn<() => number>();
  const source = { get, subscribe: vi.fn<Readable<number>["subscribe"]>() };
  const view = computed(() => bridge({ defer }, source));
  expect(() => view.get()).toThrow("cannot create a bridge");
  expect(defer).not.toHaveBeenCalled();
  expect(get).not.toHaveBeenCalled();
  expect(source.subscribe).not.toHaveBeenCalled();
});

it("blocks bridge effects while calculating and leaves the owner in control", () => {
  let close!: () => unknown;
  let notify!: () => void;
  const get = vi.fn<() => number>(() => 7);
  const release = vi.fn<() => void>();
  const local = bridge(
    {
      defer(cleanup) {
        close = cleanup;
        return {
          async [Symbol.asyncDispose]() {
            await cleanup();
          },
        };
      },
    },
    {
      get,
      subscribe(listener) {
        notify = listener;
        return { [Symbol.dispose]: release };
      },
    },
  );
  const listener = vi.fn<() => void>();
  expect(() => computed(() => local.subscribe(listener)).get()).toThrow("cannot subscribe");
  expect(() => computed(() => notify()).get()).toThrow("cannot refresh a bridge");
  expect(() => computed(() => close()).get()).toThrow("cannot dispose a bridge");
  expect(get).toHaveBeenCalledOnce();
  expect(release).not.toHaveBeenCalled();
  expect(local.get()).toBe(7);
  close();
  expect(release).toHaveBeenCalledOnce();
  expect(listener).not.toHaveBeenCalled();
});

it("settles synchronous source invalidations without nesting foreign reads", async () => {
  const owner = new Owner();
  let notify!: () => void;
  let value = 0;
  let reading = false;
  let nested = false;
  const local = bridge(owner, {
    get() {
      nested ||= reading;
      reading = true;
      const current = value;
      if (value < 5000) {
        value++;
        notify();
      }
      reading = false;
      return current;
    },
    subscribe(listener) {
      notify = listener;
      return { [Symbol.dispose]() {} };
    },
  });
  expect(local.get()).toBe(5000);
  expect(nested).toBe(false);
  await owner[Symbol.asyncDispose]();
});
