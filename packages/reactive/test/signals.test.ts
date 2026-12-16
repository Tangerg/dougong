import { describe, expect, it, vi } from "vitest";
import { batch, computed, type ReadonlySignal, signal } from "../src/index";

describe("signal", () => {
  it("keeps detached public methods bound to one signal owner", () => {
    const count = signal(0);
    const { get, set, subscribe } = count;
    const doubled = computed(() => get() * 2);
    const values: number[] = [];
    const subscription = subscribe(() => values.push(doubled.get()));

    expect(doubled.get()).toBe(0);
    set(1);
    expect(get()).toBe(1);
    expect(doubled.get()).toBe(2);
    expect(values).toEqual([2]);

    subscription[Symbol.dispose]();
    set(2);
    expect(get()).toBe(2);
    expect(doubled.get()).toBe(4);
    expect(values).toEqual([2]);
  });

  it("stores values and only notifies changes", () => {
    const count = signal(0);
    const listener = vi.fn<() => void>();

    {
      using subscription = count.subscribe(listener);

      count.set(0);
      count.set(1);
      count.set(1);

      expect(count.get()).toBe(1);
      expect(listener).toHaveBeenCalledTimes(1);
      expect(Object.isFrozen(subscription)).toBe(true);
    }

    count.set(2);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(Object.isFrozen(count)).toBe(true);
    expect(() => count.subscribe(undefined as never)).toThrow(
      "Signal subscriber must be a function",
    );
  });

  it("coalesces writes per subscription without merging subscription identities", () => {
    const left = signal(1);
    const right = signal(2);
    const listener = vi.fn<() => void>();

    left.subscribe(listener);
    right.subscribe(listener);
    left.subscribe(listener);

    batch(() => {
      left.set(3);
      right.set(4);
      left.set(5);
    });

    expect(listener).toHaveBeenCalledTimes(3);
  });

  it("orders subscriptions joining a batch by their first subsequent write", () => {
    const left = signal(0);
    const right = signal(0);
    const order: string[] = [];
    left.subscribe(() => order.push("first"));
    right.subscribe(() => order.push("right"));
    batch(() => {
      left.set(1);
      right.set(1);
      left.subscribe(() => order.push("second"));
      left.set(2);
      left.set(3);
      left.subscribe(() => order.push("last"));
    });
    expect(order).toEqual(["first", "right", "second"]);
    left.set(4);
    expect(order.slice(3)).toEqual(["first", "second", "last"]);
  });

  it("withdraws the first, middle and last pending listeners without losing later writes", () => {
    const left = signal(0);
    const right = signal(0);
    const order: string[] = [];
    const first = left.subscribe(() => order.push("first"));
    left.subscribe(() => order.push("left"));
    const middle = left.subscribe(() => order.push("middle"));
    right.subscribe(() => order.push("right"));
    const last = right.subscribe(() => order.push("last"));

    batch(() => {
      left.set(1);
      right.set(1);
      middle[Symbol.dispose]();
      first[Symbol.dispose]();
      last[Symbol.dispose]();
      left.subscribe(() => order.push("joined"));
      left.set(2);
    });
    right.set(2);
    expect(order).toEqual(["left", "right", "joined", "right"]);
  });

  it.each(["signal", "computed"] as const)(
    "withdraws only the queued %s subscription when a listener resubscribes inside a batch",
    (kind) => {
      const count = signal(0);
      const view = kind === "signal" ? count : computed(() => count.get());
      const listener = vi.fn<() => void>();
      using _peer = view.subscribe(listener);
      let replaced = view.subscribe(listener);

      batch(() => {
        count.set(1);
        replaced[Symbol.dispose]();
        replaced = view.subscribe(listener);
      });
      expect(listener).toHaveBeenCalledOnce();
      count.set(2);
      expect(listener).toHaveBeenCalledTimes(3);
      replaced[Symbol.dispose]();
    },
  );

  it("withdraws a disposed subscription before its notification turn", () => {
    const immediate = signal(0);
    const immediateListener = vi.fn<() => void>();
    let immediateSubscription = immediate.subscribe(immediateListener);
    immediate.subscribe(() => immediateSubscription[Symbol.dispose]());
    immediateSubscription[Symbol.dispose]();
    immediateSubscription = immediate.subscribe(immediateListener);

    immediate.set(1);

    const deferred = signal(0);
    const deferredListener = vi.fn<() => void>();
    let deferredSubscription = deferred.subscribe(deferredListener);
    deferred.subscribe(() => deferredSubscription[Symbol.dispose]());
    deferredSubscription[Symbol.dispose]();
    deferredSubscription = deferred.subscribe(deferredListener);

    batch(() => deferred.set(1));
    expect({
      immediate: immediateListener.mock.calls.length,
      deferred: deferredListener.mock.calls.length,
    }).toEqual({ immediate: 0, deferred: 0 });
  });

  it("notifies every subscriber before surfacing one failure or an ordered aggregate", () => {
    const value = signal(0);
    const first = new Error("first failed");
    const second = new Error("second failed");
    const later = vi.fn<() => void>();
    value.subscribe(() => {
      throw first;
    });
    value.subscribe(() => {
      if (value.get() > 1) throw second;
    });
    value.subscribe(later);

    expect(() => value.set(1)).toThrow(first);
    expect(later).toHaveBeenCalledOnce();
    expect(() => value.set(2)).toThrowError(
      expect.objectContaining({
        message: "Reactive subscribers failed",
        errors: [first, second],
      }),
    );
    expect(later).toHaveBeenCalledTimes(2);
  });

  it("preserves both callback and publication failures at a batch boundary", () => {
    const value = signal(0);
    const callbackFailure = new Error("callback failed");
    const publicationFailure = new Error("publication failed");
    value.subscribe(() => {
      throw publicationFailure;
    });

    expect(() =>
      batch(() => {
        value.set(1);
        throw callbackFailure;
      }),
    ).toThrowError(
      expect.objectContaining({
        message: "Reactive batch failed",
        errors: [callbackFailure, publicationFailure],
      }),
    );
  });

  it("preserves thrown undefined across a batch boundary", () => {
    let thrown = false;
    try {
      batch(() => {
        throw undefined;
      });
    } catch {
      thrown = true;
    }

    expect(thrown).toBe(true);
    expect(() => batch(undefined as never)).toThrow("batch() expects a function");
  });
});

describe("computed", () => {
  it("validates its callable and subscriber boundaries eagerly", () => {
    expect(() => computed(undefined as never)).toThrow("computed() expects a function");
    const value = computed(() => 1);
    expect(Object.isFrozen(value)).toBe(true);
    expect(() => value.subscribe(undefined as never)).toThrow(
      "Signal subscriber must be a function",
    );
  });

  it("tracks dynamic dependencies", () => {
    const enabled = signal(true);
    const left = signal(1);
    const right = signal(2);
    const selected = computed(() => (enabled.get() ? left.get() : right.get()));
    const listener = vi.fn<() => void>();

    expect(selected.get()).toBe(1);
    const subscription = selected.subscribe(listener);

    left.set(3);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(selected.get()).toBe(3);

    enabled.set(false);
    expect(selected.get()).toBe(2);

    listener.mockClear();
    left.set(4);
    expect(listener).not.toHaveBeenCalled();

    right.set(5);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(selected.get()).toBe(5);

    subscription[Symbol.dispose]();
  });

  it("is lazy and cached while it has no subscribers", () => {
    const value = signal(1);
    const calculate = vi.fn<() => number>(() => value.get() * 2);
    const doubled = computed(calculate);

    expect(calculate).not.toHaveBeenCalled();
    expect(doubled.get()).toBe(2);
    expect(doubled.get()).toBe(2);
    expect(calculate).toHaveBeenCalledTimes(1);

    value.set(2);
    expect(calculate).toHaveBeenCalledTimes(1);
    expect(doubled.get()).toBe(4);
    expect(calculate).toHaveBeenCalledTimes(2);
  });

  it("does not retain a subscriber when initial evaluation fails", () => {
    const enabled = signal(false);
    const calculate = vi.fn<() => number>(() => {
      if (!enabled.get()) throw new Error("cannot calculate");
      return 1;
    });
    const broken = computed(calculate);
    const listener = vi.fn<() => void>();

    expect(() => broken.subscribe(listener)).toThrow("cannot calculate");
    expect(() => broken.subscribe(listener)).toThrow("cannot calculate");
    expect(calculate).toHaveBeenCalledOnce();
    enabled.set(true);
    expect(broken.get()).toBe(1);
    expect(calculate).toHaveBeenCalledTimes(2);
    expect(listener).not.toHaveBeenCalled();
  });

  it("rejects a computed signal that reads itself", () => {
    let self!: { get(): number };
    self = computed(() => self.get() + 1);

    expect(() => self.get()).toThrowError(new TypeError("Circular computed signal"));

    let left!: { get(): number };
    let right!: { get(): number };
    left = computed(() => right.get() + 1);
    right = computed(() => left.get() + 1);

    expect(() => left.get()).toThrowError(new TypeError("Circular computed signal"));
  });

  it.each([false, true])(
    "reuses a result when an input computes an equal value (observed: %s)",
    (observed) => {
      const value = signal(1);
      const parity = vi.fn<() => number>(() => value.get() % 2);
      const oddness = computed(parity);
      const label = vi.fn<() => string>(() => `parity:${oddness.get()}`);
      const described = computed(label);
      using _subscription = observed ? described.subscribe(() => {}) : undefined;

      expect(described.get()).toBe("parity:1");
      expect(parity).toHaveBeenCalledTimes(1);
      expect(label).toHaveBeenCalledTimes(1);

      value.set(3);

      expect(described.get()).toBe("parity:1");
      expect(parity).toHaveBeenCalledTimes(2);
      expect(label).toHaveBeenCalledTimes(1);

      value.set(2);
      expect(described.get()).toBe("parity:0");
      expect(label).toHaveBeenCalledTimes(2);
    },
  );

  it("subscribes, refreshes and releases a deep cached chain", () => {
    const input = signal(0);
    const depth = 6000;
    let tip: ReadonlySignal<number> = input;
    for (let index = 0; index < depth; index++) {
      const previous = tip;
      tip = computed(() => previous.get() + 1);
      tip.get();
    }
    const seen: number[] = [];
    const subscription = tip.subscribe(() => seen.push(tip.get()));
    input.set(1);
    subscription[Symbol.dispose]();
    input.set(2);
    expect(tip.get()).toBe(depth + 2);
    expect(seen).toEqual([depth + 1]);
  });
});

it("does not visit subscriptions created during the same publication", () => {
  const source = signal(0);
  let calls = 0;
  let subscription = source.subscribe(listener);
  function listener() {
    subscription[Symbol.dispose]();
    if (++calls < 4) subscription = source.subscribe(listener);
  }
  source.set(1);
  expect(calls).toBe(1);
  subscription[Symbol.dispose]();
});

it.each([false, true])(
  "drains nested writes without reentering a subscriber (batch=%s)",
  (batched) => {
    const source = signal(0);
    const target = signal(0);
    const trace: string[] = [];
    source.subscribe(() => {
      trace.push("source:enter");
      batch(() => target.set(source.get()));
      trace.push("source:leave");
    });
    target.subscribe(() => trace.push("target"));
    if (batched) batch(() => source.set(1));
    else source.set(1);
    expect(trace).toEqual(["source:enter", "source:leave", "target"]);
  },
);

it("invalidates a branch read midway through interleaved writes while its sibling stays dirty", () => {
  const input = signal(0);
  const other = signal(0);
  const first = computed(() => input.get() + other.get());
  const second = computed(() => input.get() * 2);
  const results: number[] = [];
  using _first = first.subscribe(() => results.push(first.get()));
  using _second = second.subscribe(() => results.push(second.get()));
  batch(() => {
    input.set(1);
    input.set(2);
    other.set(4);
    expect(first.get()).toBe(6);
    input.set(3);
    input.set(5);
  });
  expect(results).toEqual([9, 10]);
  input.set(6);
  expect(results).toEqual([9, 10, 10, 12]);
});

it("requeues an already notified subscriber behind those still waiting", () => {
  const source = signal(0);
  const trace: string[] = [];
  using _first = source.subscribe(() => {
    const value = source.get();
    trace.push(`first:${value}`);
    if (value === 1) source.set(2);
  });
  using _second = source.subscribe(() => trace.push(`second:${source.get()}`));
  source.set(1);
  expect(trace).toEqual(["first:1", "second:2", "first:2"]);
});

it.each([false, true])("coalesces a diamond by downstream subscription (batch=%s)", (batched) => {
  const source = signal(1);
  const left = computed(() => source.get() * 2);
  const right = computed(() => source.get() * 3);
  const sum = computed(() => left.get() + right.get());
  const seen: number[] = [];
  sum.subscribe(() => seen.push(sum.get()));
  if (batched) batch(() => source.set(2));
  else source.set(2);
  expect(seen).toEqual([10]);
});

it("settles unequal dependency paths before notifying their shared observer", () => {
  const source = signal(1);
  const short = computed(() => source.get() * 2);
  const middle = computed(() => source.get() * 3);
  const long = computed(() => middle.get() * 2);
  const sum = computed(() => short.get() + long.get());
  const seen: number[] = [];
  sum.subscribe(() => seen.push(sum.get()));
  source.set(2);
  expect(seen).toEqual([16]);
});

it("keeps notifying after a computed calculation fails and switches dependencies", () => {
  const useRight = signal(false);
  const left = signal(1);
  const right = signal(-1);
  const selected = computed(() => {
    const value = useRight.get() ? right.get() : left.get();
    if (value < 0) throw new Error("negative value");
    return value;
  });
  const seen: number[] = [];
  using _subscription = selected.subscribe(() => seen.push(selected.get()));
  expect(() => useRight.set(true)).toThrow("negative value");
  right.set(2);
  expect(seen).toEqual([2]);
  left.set(3);
  expect(seen).toEqual([2]);
});

it("lets an unobserved computed handle a dependency's failure and recovery", () => {
  const input = signal(1);
  const value = computed(() => {
    if (input.get() < 0) throw undefined;
    return input.get();
  });
  const safe = computed(() => {
    try {
      return value.get();
    } catch {
      return "unavailable";
    }
  });
  expect(safe.get()).toBe(1);
  input.set(-1);
  expect(safe.get()).toBe("unavailable");
  input.set(2);
  expect(safe.get()).toBe(2);
});

it("rejects signal writes during calculation before they can invalidate the captured value", () => {
  const source = signal(0);
  const derived = computed(() => {
    const value = source.get();
    source.set(value + 1);
    return value;
  });
  expect(() => derived.get()).toThrow("Computed signal calculations cannot write signals");
  expect(source.get()).toBe(0);
});

it("can recover from a conditional cycle through previously cached computations", () => {
  const cyclic = signal(false);
  const left = computed((): number => (cyclic.get() ? right.get() : 1));
  const right = computed(() => left.get() + 1);
  expect(right.get()).toBe(2);
  cyclic.set(true);
  expect(() => right.get()).toThrow("Circular computed signal");
  cyclic.set(false);
  expect(right.get()).toBe(2);
});

it("keeps inputs read above a cycle out of its recovery subscriptions", () => {
  const outside = signal(0);
  const cyclic = signal(true);
  const left = computed((): number => (cyclic.get() ? right.get() : 7));
  const right = computed(() => left.get());
  const recover = computed(() => {
    try {
      return right.get();
    } catch {
      return -1;
    }
  });
  const outer = computed(() => outside.get() + recover.get());
  expect(outer.get()).toBe(-1);
  const seen: number[] = [];
  using _subscription = recover.subscribe(() => seen.push(recover.get()));
  outside.set(1);
  expect(seen).toEqual([]);
  cyclic.set(false);
  expect(seen).toEqual([7]);
  expect(outer.get()).toBe(8);
});

it("preserves a caught failure as a stable value through an observed computed chain", () => {
  const value = signal(0);
  const failure = new Error("temporarily unavailable");
  const derived = computed(() => {
    if (value.get() < 0) throw failure;
    return value.get();
  });
  const safe = computed(() => {
    try {
      return derived.get();
    } catch {
      return "unavailable";
    }
  });
  const seen: Array<number | string> = [];
  using _subscription = safe.subscribe(() => seen.push(safe.get()));
  value.set(-1);
  value.set(-2);
  value.set(2);
  expect(seen).toEqual(["unavailable", 2]);
});

it("runs computed calculations as standalone callbacks without exposing their mutable node", () => {
  let receiver: unknown = null;
  const input = signal(0);
  const derived = computed(function (this: unknown) {
    receiver = this;
    return input.get();
  });
  expect(derived.get()).toBe(0);
  expect(receiver).toBeUndefined();
});

it.each(["batch", "observer"] as const)(
  "does not replay a preceding write to a newly subscribed computed inside a %s",
  (boundary) => {
    const source = signal(0);
    const derived = computed(() => source.get() + 1);
    const first: number[] = [],
      second: number[] = [];
    using _first = derived.subscribe(() => first.push(derived.get()));
    let late!: Disposable;
    const writeThenSubscribe = () => {
      source.set(1);
      late = derived.subscribe(() => second.push(derived.get()));
    };
    if (boundary === "batch") batch(writeThenSubscribe);
    else {
      const trigger = signal(0);
      using _trigger = trigger.subscribe(writeThenSubscribe);
      trigger.set(1);
    }
    try {
      expect(first).toEqual([2]);
      expect(second).toEqual([]);
      source.set(2);
      expect(first).toEqual([2, 3]);
      expect(second).toEqual([3]);
    } finally {
      late[Symbol.dispose]();
    }
  },
);

it("rejects a failed computed's public subscription even while an indirect subscriber is observing recovery", () => {
  const input = signal(false);
  const unavailable = new Error("unavailable");
  const sometimes = computed(() => {
    if (!input.get()) throw unavailable;
    return 1;
  });
  const safe = computed(() => {
    try {
      return sometimes.get();
    } catch {
      return 0;
    }
  });
  using _subscription = safe.subscribe(() => safe.get());
  let unexpected = 0;
  expect(() => sometimes.subscribe(() => unexpected++)).toThrow(unavailable);
  input.set(true);
  expect(safe.get()).toBe(1);
  expect(unexpected).toBe(0);
});

it("validates shared branches once per source write while preserving lazy values and errors", () => {
  const input = signal(1);
  const unrelated = signal(0);
  let reads = 0;
  let tip: ReadonlySignal<number> = computed(() => {
    reads++;
    const value = input.get();
    if (value < 0) throw new Error("negative input");
    return value;
  });
  // Twenty-four diamonds have only 73 derived nodes but millions of paths to the input.
  for (let level = 0; level < 24; level++) {
    const previous = tip;
    const left = computed(() => previous.get());
    const right = computed(() => previous.get());
    tip = computed(() => left.get() + right.get());
  }
  expect(tip.get()).toBe(2 ** 24);
  unrelated.set(1);
  expect(tip.get()).toBe(2 ** 24);
  expect(reads).toBe(1);
  input.set(-1);
  expect(() => tip.get()).toThrow("negative input");
  input.set(2);
  expect(tip.get()).toBe(2 ** 25);
  expect(reads).toBe(3);
});

it.each(["left", "right"] as const)(
  "recovers every member of a conditional cycle first entered from %s",
  (entry) => {
    const cyclic = signal(true);
    const left: ReadonlySignal<number> = computed(() => (cyclic.get() ? right.get() : 1));
    const middle = computed(() => left.get() + 1);
    const right = computed(() => middle.get() + 1);
    expect(() => (entry === "left" ? left : right).get()).toThrow("Circular computed signal");
    cyclic.set(false);
    expect([middle.get(), right.get(), left.get()]).toEqual([2, 3, 1]);
  },
);

it("notifies a subscriber that caught a cycle when the inputs of the interrupted read change", () => {
  const mode = signal("cyclic");
  const cyclic = computed(() => mode.get() === "cyclic");
  const left: ReadonlySignal<number> = computed(() => (cyclic.get() ? right.get() : 1));
  const right = computed(() => left.get() + 1);
  expect(() => left.get()).toThrow("Circular computed signal");
  const safe = computed(() => {
    try {
      return right.get();
    } catch {
      return 0;
    }
  });
  const seen: number[] = [];
  using _subscription = safe.subscribe(() => seen.push(safe.get()));
  expect(safe.get()).toBe(0);
  mode.set("acyclic");
  expect(seen).toEqual([2]);
});

it("rechecks a cached branch that becomes cyclic during dependency validation", () => {
  const linkLeft = signal(false);
  const linkRight = signal(true);
  const left: ReadonlySignal<number> = computed(() => (linkLeft.get() ? right.get() : 1));
  const right = computed(() => (linkRight.get() ? left.get() : 2));
  expect(right.get()).toBe(1);
  linkLeft.set(true);
  expect(() => left.get()).toThrow("Circular computed signal");
  linkRight.set(false);
  expect(left.get()).toBe(2);
});

it("drops inputs from the branch that preceded a cached cycle", () => {
  const cyclic = signal(false);
  const value = signal(1);
  const left: ReadonlySignal<number> = computed(() => (cyclic.get() ? right.get() : value.get()));
  const right = computed(() => left.get() + 1);
  expect(right.get()).toBe(2);
  cyclic.set(true);
  const safe = computed(() => {
    try {
      return right.get();
    } catch {
      return 0;
    }
  });
  const seen: number[] = [];
  using _subscription = safe.subscribe(() => seen.push(safe.get()));
  expect(safe.get()).toBe(0);
  value.set(2);
  cyclic.set(false);
  expect(seen).toEqual([3]);
});

it("checks a subscribed diamond once per delivery even when listeners defer reading", () => {
  const input = signal(0);
  const left = computed(() => input.get());
  const right = computed(() => input.get() * 2);
  let evaluations = 0;
  const total = computed(() => {
    evaluations++;
    return left.get() + right.get();
  });
  let changes = 0;
  using _subscription = total.subscribe(() => {
    changes++;
  });
  input.set(1);
  input.set(2);
  batch(() => {
    input.set(3);
    input.set(4);
  });
  expect(changes).toBe(3);
  expect(evaluations).toBe(4);
  expect(total.get()).toBe(12);
  expect(evaluations).toBe(4);
});

it("compares each subscription with the result it joined or last received", () => {
  const input = signal(0);
  const parity = computed(() => input.get() % 2);
  const first: number[] = [];
  const second: number[] = [];
  using _first = parity.subscribe(() => first.push(parity.get()));
  let late!: Disposable;
  batch(() => {
    input.set(1);
    expect(parity.get()).toBe(1);
    late = parity.subscribe(() => second.push(parity.get()));
    input.set(2);
  });
  expect(first).toEqual([]);
  expect(second).toEqual([0]);
  input.set(3);
  expect(first).toEqual([1]);
  expect(second).toEqual([0, 1]);
  late[Symbol.dispose]();
});

it("tracks a new branch even if switching to it preserves the result", () => {
  const useRight = signal(false);
  const left = signal(1);
  const right = signal(1);
  const selected = computed(() => (useRight.get() ? right : left).get());
  const seen: number[] = [];
  using _subscription = selected.subscribe(() => seen.push(selected.get()));
  useRight.set(true);
  left.set(2);
  right.set(3);
  expect(seen).toEqual([3]);
});

const synchronousContracts = {
  batch: "Reactive batches must be synchronous",
  computed: "Computed signal calculations must be synchronous",
  subscriber: "Signal subscribers must be synchronous",
} as const;

it("accepts synchronous data whose proxy only permits property reads", () => {
  const data = new Proxy(
    { value: 1 },
    {
      has() {
        throw new Error("Membership is unavailable");
      },
    },
  );
  expect(batch(() => data)).toBe(data);
});

it.each(["batch", "computed", "subscriber"] as const)(
  "observes the asynchronous result rejected at the %s boundary",
  async (boundary) => {
    const failure = new Error("async reactive callback failed");
    const observe = vi.fn<(resolve: unknown, reject: (error: unknown) => void) => void>(
      (_resolve, reject) => reject(failure),
    );
    const readThen = vi.fn<() => typeof observe | undefined>().mockReturnValueOnce(observe);
    // oxlint-disable-next-line unicorn/no-thenable -- A one-use getter exposes the rejected protocol method.
    const result: object = Object.defineProperty({}, "then", { get: readThen });
    const source = signal(0);
    const subscription = boundary === "subscriber" ? source.subscribe(() => result) : undefined;

    expect(() => {
      if (boundary === "batch") batch(() => result);
      else if (boundary === "computed") computed(() => result).get();
      else source.set(1);
    }).toThrowError(new TypeError(synchronousContracts[boundary]));
    expect(readThen).toHaveBeenCalledOnce();
    expect(observe).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(observe).toHaveBeenCalledOnce();
    expect(observe.mock.contexts).toEqual([result]);
    subscription?.[Symbol.dispose]();
  },
);
