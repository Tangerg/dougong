import { describe, expect, it, vi } from "vitest";
import { expectCollected } from "../../../shared/test-support/garbage";
import { batch, computed, type Signal, signal } from "../src/index";

describe("signal", () => {
  it("publishes only the read capability and treats functions as data", () => {
    const initial = () => 0;
    const next = vi.fn<() => number>(() => 1);
    const pair = signal(initial);
    expect(Object.isFrozen(pair)).toBe(true);
    const [value, setValue] = pair;
    expect(Object.isFrozen(value)).toBe(true);
    expect(Reflect.ownKeys(value).sort()).toEqual(["get", "subscribe"]);
    expect(value.get()).toBe(initial);
    setValue(next);
    expect(value.get()).toBe(next);
    expect(next).not.toHaveBeenCalled();
  });

  it("keeps detached public methods bound to one signal owner", () => {
    const [count, setCount] = signal(0);
    const { get, subscribe } = count;
    const doubled = computed(() => get() * 2);
    const values: number[] = [];
    const subscription = subscribe(() => values.push(doubled.get()));

    expect(doubled.get()).toBe(0);
    setCount(1);
    expect(get()).toBe(1);
    expect(doubled.get()).toBe(2);
    expect(values).toEqual([2]);

    subscription[Symbol.dispose]();
    setCount(2);
    expect(get()).toBe(2);
    expect(doubled.get()).toBe(4);
    expect(values).toEqual([2]);
  });

  it("stores values and only notifies changes", () => {
    const [count, setCount] = signal(0);
    const listener = vi.fn<() => void>();

    {
      using subscription = count.subscribe(listener);

      setCount(0);
      setCount(1);
      setCount(1);

      expect(count.get()).toBe(1);
      expect(listener).toHaveBeenCalledTimes(1);
      expect(Object.isFrozen(subscription)).toBe(true);
    }

    setCount(2);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(Object.isFrozen(count)).toBe(true);
    expect(() => count.subscribe(undefined as never)).toThrow(
      "Signal subscriber must be a function",
    );
  });

  it("coalesces writes per subscription without merging subscription identities", () => {
    const [left, setLeft] = signal(1);
    const [right, setRight] = signal(2);
    const listener = vi.fn<() => void>();

    left.subscribe(listener);
    right.subscribe(listener);
    left.subscribe(listener);

    batch(() => {
      setLeft(3);
      setRight(4);
      setLeft(5);
    });

    expect(listener).toHaveBeenCalledTimes(3);
  });

  it("orders subscribers at commit by first staged source and then subscription order", () => {
    const [left, setLeft] = signal(0);
    const [right, setRight] = signal(0);
    const order: string[] = [];
    left.subscribe(() => order.push("first"));
    right.subscribe(() => order.push("right"));
    batch(() => {
      setLeft(1);
      setRight(1);
      left.subscribe(() => order.push("second"));
      setLeft(2);
      setLeft(3);
      left.subscribe(() => order.push("last"));
    });
    expect(order).toEqual(["first", "second", "last", "right"]);
    setLeft(4);
    expect(order.slice(4)).toEqual(["first", "second", "last"]);
  });

  it("withdraws subscriptions before commit without losing later writes", () => {
    const [left, setLeft] = signal(0);
    const [right, setRight] = signal(0);
    const order: string[] = [];
    const first = left.subscribe(() => order.push("first"));
    left.subscribe(() => order.push("left"));
    const middle = left.subscribe(() => order.push("middle"));
    right.subscribe(() => order.push("right"));
    const last = right.subscribe(() => order.push("last"));

    batch(() => {
      setLeft(1);
      setRight(1);
      middle[Symbol.dispose]();
      first[Symbol.dispose]();
      last[Symbol.dispose]();
      left.subscribe(() => order.push("joined"));
      setLeft(2);
    });
    setRight(2);
    expect(order).toEqual(["left", "joined", "right", "right"]);
  });

  it.each(["signal", "computed"] as const)(
    "delivers the final commit to both live %s subscriptions when a listener resubscribes",
    (kind) => {
      const [count, setCount] = signal(0);
      const view = kind === "signal" ? count : computed(() => count.get());
      const listener = vi.fn<() => void>();
      using _peer = view.subscribe(listener);
      let replaced = view.subscribe(listener);

      batch(() => {
        setCount(1);
        replaced[Symbol.dispose]();
        replaced = view.subscribe(listener);
      });
      expect(listener).toHaveBeenCalledTimes(2);
      setCount(2);
      expect(listener).toHaveBeenCalledTimes(4);
      replaced[Symbol.dispose]();
    },
  );

  it("unlinks the first, middle and last pending listeners during delivery", () => {
    const [value, setValue] = signal(0);
    const seen: number[] = [];
    using _first = value.subscribe(() => {
      first[Symbol.dispose]();
      middle[Symbol.dispose]();
      last[Symbol.dispose]();
    });
    const first = value.subscribe(() => seen.push(1));
    using _second = value.subscribe(() => seen.push(2));
    const middle = value.subscribe(() => seen.push(3));
    using _fourth = value.subscribe(() => seen.push(4));
    const last = value.subscribe(() => seen.push(5));
    setValue(1);
    expect(seen).toEqual([2, 4]);
  });

  it("withdraws a disposed subscription before its notification turn", () => {
    const [immediate, setImmediate] = signal(0);
    const immediateListener = vi.fn<() => void>();
    let immediateSubscription = immediate.subscribe(immediateListener);
    immediate.subscribe(() => immediateSubscription[Symbol.dispose]());
    immediateSubscription[Symbol.dispose]();
    immediateSubscription = immediate.subscribe(immediateListener);

    setImmediate(1);

    const [deferred, setDeferred] = signal(0);
    const deferredListener = vi.fn<() => void>();
    let deferredSubscription = deferred.subscribe(deferredListener);
    deferred.subscribe(() => deferredSubscription[Symbol.dispose]());
    deferredSubscription[Symbol.dispose]();
    deferredSubscription = deferred.subscribe(deferredListener);

    batch(() => setDeferred(1));
    expect({
      immediate: immediateListener.mock.calls.length,
      deferred: deferredListener.mock.calls.length,
    }).toEqual({ immediate: 0, deferred: 0 });
  });

  it("notifies every subscriber before surfacing one failure or an ordered aggregate", () => {
    const [value, setValue] = signal(0);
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

    expect(() => setValue(1)).toThrow(first);
    expect(later).toHaveBeenCalledOnce();
    expect(() => setValue(2)).toThrowError(
      expect.objectContaining({
        message: "Reactive subscribers failed",
        errors: [first, second],
      }),
    );
    expect(later).toHaveBeenCalledTimes(2);
  });

  it("preserves both callback and publication failures at a batch boundary", () => {
    const [value, setValue] = signal(0);
    const callbackFailure = new Error("callback failed");
    const publicationFailure = new Error("publication failed");
    value.subscribe(() => {
      throw publicationFailure;
    });

    expect(() =>
      batch(() => {
        setValue(1);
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
    const [enabled, setEnabled] = signal(true);
    const [left, setLeft] = signal(1);
    const [right, setRight] = signal(2);
    const selected = computed(() => (enabled.get() ? left.get() : right.get()));
    const listener = vi.fn<() => void>();

    expect(selected.get()).toBe(1);
    const subscription = selected.subscribe(listener);

    setLeft(3);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(selected.get()).toBe(3);

    setEnabled(false);
    expect(selected.get()).toBe(2);

    listener.mockClear();
    setLeft(4);
    expect(listener).not.toHaveBeenCalled();

    setRight(5);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(selected.get()).toBe(5);

    subscription[Symbol.dispose]();
  });

  it("is lazy and cached while it has no subscribers", () => {
    const [value, setValue] = signal(1);
    const calculate = vi.fn<() => number>(() => value.get() * 2);
    const doubled = computed(calculate);

    expect(calculate).not.toHaveBeenCalled();
    expect(doubled.get()).toBe(2);
    expect(doubled.get()).toBe(2);
    expect(calculate).toHaveBeenCalledTimes(1);

    setValue(2);
    expect(calculate).toHaveBeenCalledTimes(1);
    expect(doubled.get()).toBe(4);
    expect(calculate).toHaveBeenCalledTimes(2);
  });

  it("releases the last observed branch and can attach it again after idle writes", async () => {
    const [source, write] = signal(1);
    const calculate = vi.fn<() => number>(() => source.get() * 2);
    const shared = computed(calculate);
    const visits: number[] = [];
    function attach() {
      const leaf = computed(() => shared.get() + 1);
      const subscription = leaf.subscribe(() => visits.push(leaf.get()));
      return { leaf: new WeakRef(leaf), subscription };
    }
    const direct = shared.subscribe(() => visits.push(shared.get()));
    const { leaf, subscription } = attach();
    direct[Symbol.dispose]();
    write(2);
    subscription[Symbol.dispose]();
    write(3);
    expect(calculate).toHaveBeenCalledTimes(2);
    await expectCollected({ leaf });
    using _again = shared.subscribe(() => visits.push(shared.get()));
    expect(shared.get()).toBe(6);
    write(4);
    expect(visits).toEqual([5, 8]);
    subscription[Symbol.dispose]();
  });

  it("does not retain a subscriber when initial evaluation fails", () => {
    const [enabled, setEnabled] = signal(false);
    const calculate = vi.fn<() => number>(() => {
      if (!enabled.get()) throw new Error("cannot calculate");
      return 1;
    });
    const broken = computed(calculate);
    const listener = vi.fn<() => void>();

    expect(() => broken.subscribe(listener)).toThrow("cannot calculate");
    expect(() => broken.subscribe(listener)).toThrow("cannot calculate");
    expect(calculate).toHaveBeenCalledOnce();
    setEnabled(true);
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
      const [value, setValue] = signal(1);
      const parity = vi.fn<() => number>(() => value.get() % 2);
      const oddness = computed(parity);
      const label = vi.fn<() => string>(() => `parity:${oddness.get()}`);
      const described = computed(label);
      using _subscription = observed ? described.subscribe(() => {}) : undefined;

      expect(described.get()).toBe("parity:1");
      expect(parity).toHaveBeenCalledTimes(1);
      expect(label).toHaveBeenCalledTimes(1);

      setValue(3);

      expect(described.get()).toBe("parity:1");
      expect(parity).toHaveBeenCalledTimes(2);
      expect(label).toHaveBeenCalledTimes(1);

      setValue(2);
      expect(described.get()).toBe("parity:0");
      expect(label).toHaveBeenCalledTimes(2);
    },
  );

  it("subscribes, refreshes and releases a deep cached chain", () => {
    const [input, setInput] = signal(0);
    const depth = 6000;
    let tip: Signal<number> = input;
    for (let index = 0; index < depth; index++) {
      const previous = tip;
      tip = computed(() => previous.get() + 1);
      tip.get();
    }
    const seen: number[] = [];
    const subscription = tip.subscribe(() => seen.push(tip.get()));
    setInput(1);
    subscription[Symbol.dispose]();
    setInput(2);
    expect(tip.get()).toBe(depth + 2);
    expect(seen).toEqual([depth + 1]);
  });

  it("settles a deep cached chain even when every level reads a changed input first", () => {
    const [input, write] = signal(0);
    const depth = 6000;
    let tip = input;
    for (let index = 0; index < depth; index++) {
      const previous = tip;
      tip = computed(() => input.get() + previous.get());
      tip.get();
    }
    const seen: number[] = [];
    const subscription = tip.subscribe(() => seen.push(tip.get()));
    write(1);
    subscription[Symbol.dispose]();
    expect(seen).toEqual([depth + 1]);
    write(2);
    expect(tip.get()).toBe(2 * (depth + 1));
  });
});

it("does not visit subscriptions created during the same publication", () => {
  const [source, setSource] = signal(0);
  let calls = 0;
  let subscription = source.subscribe(listener);
  function listener() {
    subscription[Symbol.dispose]();
    if (++calls < 4) subscription = source.subscribe(listener);
  }
  setSource(1);
  expect(calls).toBe(1);
  subscription[Symbol.dispose]();
});

it.each([false, true])(
  "drains nested writes without reentering a subscriber (batch=%s)",
  (batched) => {
    const [source, setSource] = signal(0);
    const [target, setTarget] = signal(0);
    const trace: string[] = [];
    source.subscribe(() => {
      trace.push("source:enter");
      batch(() => setTarget(source.get()));
      trace.push("source:leave");
    });
    target.subscribe(() => trace.push("target"));
    if (batched) batch(() => setSource(1));
    else setSource(1);
    expect(trace).toEqual(["source:enter", "source:leave", "target"]);
  },
);

it("keeps nested batches on one committed snapshot across interleaved writes", () => {
  const [input, setInput] = signal(0);
  const [other, setOther] = signal(0);
  const first = computed(() => input.get() + other.get());
  const second = computed(() => input.get() * 2);
  const results: number[] = [];
  using _first = first.subscribe(() => results.push(first.get()));
  using _second = second.subscribe(() => results.push(second.get()));
  batch(() => {
    setInput(1);
    setInput(2);
    batch(() => {
      setOther(4);
      expect(first.get()).toBe(0);
    });
    expect(other.get()).toBe(0);
    expect(first.get()).toBe(0);
    expect(second.get()).toBe(0);
    setInput(3);
    setInput(5);
  });
  expect(results).toEqual([9, 10]);
  setInput(6);
  expect(results).toEqual([9, 10, 10, 12]);
});

it("gives every subscriber the same snapshot before committing reentrant writes", () => {
  const [source, setSource] = signal(0);
  const trace: string[] = [];
  using _first = source.subscribe(() => {
    const value = source.get();
    trace.push(`first:${value}`);
    if (value === 1) setSource(2);
  });
  using _second = source.subscribe(() => trace.push(`second:${source.get()}`));
  setSource(1);
  expect(trace).toEqual(["first:1", "second:1", "first:2", "second:2"]);
});

it("drops round trips without invalidating even a lazily read branch", () => {
  const [input, setInput] = signal<number | undefined>(undefined);
  const invalidated = vi.fn<() => void>();
  const calculate = vi.fn<() => number>(() => input.get() ?? 0);
  const result = computed(calculate);
  using _input = input.subscribe(invalidated);
  expect(result.get()).toBe(0);
  batch(() => {
    setInput(1);
    setInput(undefined);
  });
  expect(result.get()).toBe(0);
  expect(invalidated).not.toHaveBeenCalled();
  expect(calculate).toHaveBeenCalledOnce();
});

it("commits reentrant writes together and collects failures in delivery order", () => {
  const [left, setLeft] = signal(0);
  const [right, setRight] = signal(0);
  const total = computed(() => left.get() + right.get());
  const seen: number[] = [];
  const first = new Error("first");
  const second = new Error("second");
  let duringWrite: number | undefined;
  using _input = left.subscribe(() => {
    if (left.get() === 1) {
      setLeft(2);
      batch(() => setRight(4));
      duringWrite = total.get();
      throw first;
    }
    throw second;
  });
  using _sum = total.subscribe(() => seen.push(total.get()));
  expect(() => setLeft(1)).toThrow(expect.objectContaining({ errors: [first, second] }));
  expect(duringWrite).toBe(1);
  expect(seen).toEqual([1, 6]);
  expect(right.get()).toBe(4);
});

it("allows withdrawal of an already queued peer and joins new listeners on the next commit", () => {
  const [source, setSource] = signal(0);
  const seen: number[] = [];
  const skipped = vi.fn<() => void>();
  let late!: Disposable;
  using _writer = source.subscribe(() => {
    if (source.get() !== 1) return;
    peer[Symbol.dispose]();
    setSource(2);
    late = source.subscribe(() => seen.push(source.get()));
  });
  const peer = source.subscribe(skipped);
  setSource(1);
  expect(skipped).not.toHaveBeenCalled();
  expect(seen).toEqual([2]);
  late[Symbol.dispose]();
});

it.each([false, true])("coalesces a diamond by downstream subscription (batch=%s)", (batched) => {
  const [source, setSource] = signal(1);
  const left = computed(() => source.get() * 2);
  const right = computed(() => source.get() * 3);
  const sum = computed(() => left.get() + right.get());
  const seen: number[] = [];
  sum.subscribe(() => seen.push(sum.get()));
  if (batched) batch(() => setSource(2));
  else setSource(2);
  expect(seen).toEqual([10]);
});

it("settles unequal dependency paths before notifying their shared observer", () => {
  const [source, setSource] = signal(1);
  const short = computed(() => source.get() * 2);
  const middle = computed(() => source.get() * 3);
  const long = computed(() => middle.get() * 2);
  const sum = computed(() => short.get() + long.get());
  const seen: number[] = [];
  sum.subscribe(() => seen.push(sum.get()));
  setSource(2);
  expect(seen).toEqual([16]);
});

it("keeps notifying after a computed calculation fails and switches dependencies", () => {
  const [useRight, setUseRight] = signal(false);
  const [left, setLeft] = signal(1);
  const [right, setRight] = signal(-1);
  const selected = computed(() => {
    const value = useRight.get() ? right.get() : left.get();
    if (value < 0) throw new Error("negative value");
    return value;
  });
  const seen: number[] = [];
  using _subscription = selected.subscribe(() => seen.push(selected.get()));
  expect(() => setUseRight(true)).toThrow("negative value");
  setRight(2);
  expect(seen).toEqual([2]);
  setLeft(3);
  expect(seen).toEqual([2]);
});

it("lets an unobserved computed handle a dependency's failure and recovery", () => {
  const [input, setInput] = signal(1);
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
  setInput(-1);
  expect(safe.get()).toBe("unavailable");
  setInput(2);
  expect(safe.get()).toBe(2);
});

it("rejects signal writes during calculation before they can invalidate the captured value", () => {
  const [source, setSource] = signal(0);
  const derived = computed(() => {
    const value = source.get();
    setSource(value + 1);
    return value;
  });
  expect(() => derived.get()).toThrow("Computed signal calculations cannot write signals");
  expect(source.get()).toBe(0);
});

it("can recover from a conditional cycle through previously cached computations", () => {
  const [cyclic, setCyclic] = signal(false);
  const left = computed((): number => (cyclic.get() ? right.get() : 1));
  const right = computed(() => left.get() + 1);
  expect(right.get()).toBe(2);
  setCyclic(true);
  expect(() => right.get()).toThrow("Circular computed signal");
  setCyclic(false);
  expect(right.get()).toBe(2);
});

it("keeps inputs read above a cycle out of its recovery subscriptions", () => {
  const [outside, setOutside] = signal(0);
  const [cyclic, setCyclic] = signal(true);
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
  setOutside(1);
  expect(seen).toEqual([]);
  setCyclic(false);
  expect(seen).toEqual([7]);
  expect(outer.get()).toBe(8);
});

it("preserves a caught failure as a stable value through an observed computed chain", () => {
  const [value, setValue] = signal(0);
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
  setValue(-1);
  setValue(-2);
  setValue(2);
  expect(seen).toEqual(["unavailable", 2]);
});

it("runs computed calculations as standalone callbacks without exposing their mutable node", () => {
  let receiver: unknown = null;
  const [input] = signal(0);
  const derived = computed(function (this: unknown) {
    receiver = this;
    return input.get();
  });
  expect(derived.get()).toBe(0);
  expect(receiver).toBeUndefined();
});

it.each(["batch", "observer"] as const)(
  "includes a subscription created before commit inside the %s",
  (boundary) => {
    const [source, setSource] = signal(0);
    const derived = computed(() => source.get() + 1);
    const first: number[] = [],
      second: number[] = [];
    using _first = derived.subscribe(() => first.push(derived.get()));
    let late!: Disposable;
    const writeThenSubscribe = () => {
      setSource(1);
      late = derived.subscribe(() => second.push(derived.get()));
    };
    if (boundary === "batch") batch(writeThenSubscribe);
    else {
      const [trigger, setTrigger] = signal(0);
      using _trigger = trigger.subscribe(writeThenSubscribe);
      setTrigger(1);
    }
    try {
      expect(first).toEqual([2]);
      expect(second).toEqual([2]);
      setSource(2);
      expect(first).toEqual([2, 3]);
      expect(second).toEqual([2, 3]);
    } finally {
      late[Symbol.dispose]();
    }
  },
);

it("rejects a failed computed's public subscription even while an indirect subscriber is observing recovery", () => {
  const [input, setInput] = signal(false);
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
  setInput(true);
  expect(safe.get()).toBe(1);
  expect(unexpected).toBe(0);
});

it("validates shared branches once per source write while preserving lazy values and errors", () => {
  const [input, setInput] = signal(1);
  const [, setUnrelated] = signal(0);
  let reads = 0;
  let tip: Signal<number> = computed(() => {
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
  setUnrelated(1);
  expect(tip.get()).toBe(2 ** 24);
  expect(reads).toBe(1);
  setInput(-1);
  expect(() => tip.get()).toThrow("negative input");
  setInput(2);
  expect(tip.get()).toBe(2 ** 25);
  expect(reads).toBe(3);
});

it.each(["left", "right"] as const)(
  "recovers every member of a conditional cycle first entered from %s",
  (entry) => {
    const [cyclic, setCyclic] = signal(true);
    const left: Signal<number> = computed(() => (cyclic.get() ? right.get() : 1));
    const middle = computed(() => left.get() + 1);
    const right = computed(() => middle.get() + 1);
    expect(() => (entry === "left" ? left : right).get()).toThrow("Circular computed signal");
    setCyclic(false);
    expect([middle.get(), right.get(), left.get()]).toEqual([2, 3, 1]);
  },
);

it("notifies a subscriber that caught a cycle when the inputs of the interrupted read change", () => {
  const [mode, setMode] = signal("cyclic");
  const cyclic = computed(() => mode.get() === "cyclic");
  const left: Signal<number> = computed(() => (cyclic.get() ? right.get() : 1));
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
  setMode("acyclic");
  expect(seen).toEqual([2]);
});

it("rechecks a cached branch that becomes cyclic during dependency validation", () => {
  const [linkLeft, setLinkLeft] = signal(false);
  const [linkRight, setLinkRight] = signal(true);
  const left: Signal<number> = computed(() => (linkLeft.get() ? right.get() : 1));
  const right = computed(() => (linkRight.get() ? left.get() : 2));
  expect(right.get()).toBe(1);
  setLinkLeft(true);
  expect(() => left.get()).toThrow("Circular computed signal");
  setLinkRight(false);
  expect(left.get()).toBe(2);
});

it.each([true, false])(
  "drops a stale path before reversing dependencies (observed=%s)",
  (observed) => {
    const [reverse, flip] = signal(false);
    const first: Signal<number> = computed(() => (reverse.get() ? second.get() : 0));
    const second: Signal<number> = computed(() => (reverse.get() ? 1 : third.get()));
    const third = computed(() => (reverse.get() ? first.get() : 2));
    const values = [first, second, third];
    const read = () => values.map((node) => node.get());
    expect(read()).toEqual([0, 2, 2]);
    const seen: number[][] = [];
    const subscriptions = observed
      ? values.map((node) => node.subscribe(() => seen.push(read())))
      : [];
    try {
      flip(true);
      expect(read()).toEqual([1, 1, 1]);
      flip(false);
      expect(read()).toEqual([0, 2, 2]);
      expect(seen).toEqual(
        observed ? [...Array(3).fill([1, 1, 1]), ...Array(3).fill([0, 2, 2])] : [],
      );
    } finally {
      for (const subscription of subscriptions) subscription[Symbol.dispose]();
    }
  },
);

it("settles observed calculations before delivering source and derived notifications", () => {
  const [source, write] = signal(0);
  const [other, writeOther] = signal(0);
  const trace: string[] = [];
  const result = computed(() => {
    trace.push("calculate");
    return batch(() => source.get() + other.get());
  });
  using _result = result.subscribe(() => trace.push("derived"));
  using _source = source.subscribe(() => {
    trace.push("source");
    expect(result.get()).toBe(3);
  });
  using _other = other.subscribe(() => trace.push("other"));
  trace.length = 0;
  batch(() => {
    write(1);
    writeOther(2);
  });
  expect(trace).toEqual(["calculate", "source", "other", "derived"]);
});

it("drops inputs from the branch that preceded a cached cycle", () => {
  const [cyclic, setCyclic] = signal(false);
  const [value, setValue] = signal(1);
  const left: Signal<number> = computed(() => (cyclic.get() ? right.get() : value.get()));
  const right = computed(() => left.get() + 1);
  expect(right.get()).toBe(2);
  setCyclic(true);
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
  setValue(2);
  setCyclic(false);
  expect(seen).toEqual([3]);
});

it("checks a subscribed diamond once per delivery even when listeners defer reading", () => {
  const [input, setInput] = signal(0);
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
  setInput(1);
  setInput(2);
  batch(() => {
    setInput(3);
    setInput(4);
  });
  expect(changes).toBe(3);
  expect(evaluations).toBe(4);
  expect(total.get()).toBe(12);
  expect(evaluations).toBe(4);
});

it("never exposes an intermediate result to a computed subscription joining a batch", () => {
  const [input, setInput] = signal(0);
  const parity = computed(() => input.get() % 2);
  const first: number[] = [];
  const second: number[] = [];
  using _first = parity.subscribe(() => first.push(parity.get()));
  let late!: Disposable;
  batch(() => {
    setInput(1);
    expect(parity.get()).toBe(0);
    late = parity.subscribe(() => second.push(parity.get()));
    setInput(2);
  });
  expect(first).toEqual([]);
  expect(second).toEqual([]);
  setInput(3);
  expect(first).toEqual([1]);
  expect(second).toEqual([1]);
  late[Symbol.dispose]();
});

it("settles shared inputs when branches switch in a batch and after the last observer leaves", () => {
  const [input, write] = signal(1);
  const [useRight, select] = signal(false);
  const [offset, adjust] = signal(1);
  const total = computed(() => input.get() * 2);
  const left = computed(() => total.get() + offset.get());
  const right = computed(() => total.get() - 1);
  const selected = computed(() => (useRight.get() ? right : left).get());
  const seen: number[] = [];
  const subscription = selected.subscribe(() => seen.push(selected.get()));
  batch(() => {
    select(true);
    write(5);
  });
  adjust(7);
  write(6);
  select(false);
  expect(seen).toEqual([9, 11, 19]);
  subscription[Symbol.dispose]();
  write(8);
  select(true);
  expect(selected.get()).toBe(15);
  using _again = selected.subscribe(() => seen.push(selected.get()));
  write(9);
  expect(seen).toEqual([9, 11, 19, 17]);
});

it("tracks a new branch even if switching to it preserves the result", () => {
  const [useRight, setUseRight] = signal(false);
  const [left, setLeft] = signal(1);
  const [right, setRight] = signal(1);
  const selected = computed(() => (useRight.get() ? right : left).get());
  const seen: number[] = [];
  using _subscription = selected.subscribe(() => seen.push(selected.get()));
  setUseRight(true);
  setLeft(2);
  setRight(3);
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
    const [source, setSource] = signal(0);
    const subscription = boundary === "subscriber" ? source.subscribe(() => result) : undefined;

    expect(() => {
      if (boundary === "batch") batch(() => result);
      else if (boundary === "computed") computed(() => result).get();
      else setSource(1);
    }).toThrowError(new TypeError(synchronousContracts[boundary]));
    expect(readThen).toHaveBeenCalledOnce();
    expect(observe).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(observe).toHaveBeenCalledOnce();
    expect(observe.mock.contexts).toEqual([result]);
    subscription?.[Symbol.dispose]();
  },
);

it.each(["source", "computed"] as const)(
  "prevents a calculation from accumulating %s subscriptions across reevaluations",
  (kind) => {
    const [revision, setRevision] = signal(0);
    const [source, setSource] = signal(0);
    const view = kind === "source" ? source : computed(() => source.get());
    const listener = vi.fn<() => void>();
    const derived = computed(() => {
      if (revision.get() < 2) view.subscribe(listener);
      return view.get();
    });
    expect(() => derived.get()).toThrow("cannot subscribe");
    setRevision(1);
    expect(() => derived.get()).toThrow("cannot subscribe");
    setRevision(2);
    expect(derived.get()).toBe(0);
    setSource(1);
    expect(derived.get()).toBe(1);
    expect(listener).not.toHaveBeenCalled();
    using _subscription = view.subscribe(listener);
    setSource(2);
    expect(listener).toHaveBeenCalledOnce();
  },
);

it("attaches nested computations in the order their reads settle", () => {
  const [enabled, setEnabled] = signal(false);
  const [input, setInput] = signal(1);
  const inner = computed(() => (enabled.get() ? input.get() : 0));
  const outer = computed(() => (enabled.get() ? input.get() + inner.get() : 0));
  const order: string[] = [];
  using _outer = outer.subscribe(() => order.push("outer"));
  using _inner = inner.subscribe(() => order.push("inner"));
  setEnabled(true);
  expect(outer.get()).toBe(2);
  order.length = 0;
  setInput(2);
  expect(order).toEqual(["inner", "outer"]);
  expect(outer.get()).toBe(4);
});

it.each([true, false])(
  "preserves active edges through reordered, repeated and removed inputs (observed=%s)",
  (observed) => {
    const [left, setLeft] = signal(1);
    const [middle, setMiddle] = signal(2);
    const [right, setRight] = signal(3);
    const [order, setOrder] = signal([left, middle, right]);
    const calculate = vi.fn<() => number>(() =>
      order.get().reduce((n, value) => n * 10 + value.get(), 0),
    );
    const result = computed(calculate);
    const seen: number[] = [];
    using _subscription = observed ? result.subscribe(() => seen.push(result.get())) : undefined;
    expect(result.get()).toBe(123);
    setOrder([middle, middle, left, right, left, middle]);
    expect(result.get()).toBe(221312);
    setOrder([right, left]);
    expect(result.get()).toBe(31);
    setMiddle(4);
    expect(result.get()).toBe(31);
    expect(calculate).toHaveBeenCalledTimes(3);
    setLeft(5);
    expect(result.get()).toBe(35);
    setOrder([middle, right, left, middle]);
    expect(result.get()).toBe(4354);
    setRight(6);
    expect(result.get()).toBe(4654);
    setOrder([]);
    expect(result.get()).toBe(0);
    setLeft(7);
    expect(result.get()).toBe(0);
    expect(calculate).toHaveBeenCalledTimes(7);
    expect(seen).toEqual(observed ? [221312, 31, 35, 4354, 4654, 0] : []);
  },
);
