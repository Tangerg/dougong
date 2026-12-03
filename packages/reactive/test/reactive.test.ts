import budget from "../../../tooling/architecture/public-api.json" with { type: "json" };
import { describe, expect, it, vi } from "vitest";
import * as reactive from "../src/index";
import { assertPromiseRuntime, resolveDisposalSymbol } from "../src/disposal-runtime";

const { batch, computed, signal } = reactive;

describe("public API surface", () => {
  it("keeps the reactive value-export budget explicit", () => {
    expect(Object.keys(reactive).sort()).toEqual([...budget["@dougongjs/reactive"].values].sort());
  });

  it("fails explicitly when Promise.withResolvers is unavailable", () => {
    expect(() => assertPromiseRuntime(undefined)).toThrow(
      "Unsupported JavaScript runtime: Promise.withResolvers is required",
    );
  });

  it("uses stable disposal protocol keys when the runtime lacks the well-known symbols", () => {
    expect(resolveDisposalSymbol(undefined, "Symbol.dispose")).toBe(Symbol.for("Symbol.dispose"));
    expect(resolveDisposalSymbol(undefined, "Symbol.asyncDispose")).toBe(
      Symbol.for("Symbol.asyncDispose"),
    );
  });
});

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

  it("treats repeated listener functions as independent subscriptions", () => {
    const count = signal(0);
    const listener = vi.fn<() => void>();
    const first = count.subscribe(listener);
    const second = count.subscribe(listener);

    count.set(1);
    expect(listener).toHaveBeenCalledTimes(2);

    first[Symbol.dispose]();
    count.set(2);
    expect(listener).toHaveBeenCalledTimes(3);

    second[Symbol.dispose]();
    count.set(3);
    expect(listener).toHaveBeenCalledTimes(3);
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

  it("notifies every subscriber before surfacing their failures", () => {
    const value = signal(0);
    const second = vi.fn<() => void>();
    value.subscribe(() => {
      throw new Error("first failed");
    });
    value.subscribe(second);

    expect(() => value.set(1)).toThrow("first failed");
    expect(second).toHaveBeenCalledOnce();
  });

  it("rejects asynchronous subscribers without leaking their rejection", async () => {
    const value = signal(0);
    const failure = new Error("async subscriber failed");
    const rejected = Promise.reject(failure);
    value.subscribe((): unknown => rejected);

    expect(() => value.set(1)).toThrow("Signal subscribers must be synchronous");
    await expect(rejected).rejects.toBe(failure);
  });

  it("aggregates multiple subscriber failures in notification order", () => {
    const value = signal(0);
    const first = new Error("first failed");
    const second = new Error("second failed");
    value.subscribe(() => {
      throw first;
    });
    value.subscribe(() => {
      throw second;
    });

    expect(() => value.set(1)).toThrowError(
      expect.objectContaining({
        message: "Reactive subscribers failed",
        errors: [first, second],
      }),
    );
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

  it("rejects asynchronous batch callbacks", async () => {
    expect(() =>
      batch<unknown>(async () => {
        throw new Error("async batch failure");
      }),
    ).toThrow("Reactive batches must be synchronous");
    await Promise.resolve();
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

  it("keeps repeated listener functions independently disposable", () => {
    const source = signal(0);
    const derived = computed(() => source.get());
    const listener = vi.fn<() => void>();
    const first = derived.subscribe(listener);
    const second = derived.subscribe(listener);

    source.set(1);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(derived.get()).toBe(1);

    first[Symbol.dispose]();
    source.set(2);
    expect(listener).toHaveBeenCalledTimes(3);
    expect(derived.get()).toBe(2);

    second[Symbol.dispose]();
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

  it("validates nested computed signals lazily", () => {
    const value = signal(1);
    const doubled = computed(() => value.get() * 2);
    const formatted = computed(() => `value:${doubled.get()}`);

    expect(formatted.get()).toBe("value:2");
    value.set(3);
    expect(formatted.get()).toBe("value:6");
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

  it("detaches its dependency subscriptions when its last subscriber leaves", () => {
    const value = signal(1);
    const calculate = vi.fn<() => number>(() => value.get() * 2);
    const doubled = computed(calculate);
    const listener = vi.fn<() => void>();

    const subscription = doubled.subscribe(listener);
    expect(calculate).toHaveBeenCalledTimes(1);
    value.set(2);
    expect(listener).toHaveBeenCalledOnce();

    subscription[Symbol.dispose]();
    value.set(3);
    expect(listener).toHaveBeenCalledOnce();
    expect(doubled.get()).toBe(6);
  });

  it("stops an unobserved chain when a dependency recomputes to an equal value", () => {
    const value = signal(1);
    const parity = vi.fn<() => number>(() => value.get() % 2);
    const oddness = computed(parity);
    const label = vi.fn<() => string>(() => `parity:${oddness.get()}`);
    const described = computed(label);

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
  });

  it("rejects asynchronous computed calculations", async () => {
    const value = signal(1);
    const derived = computed<unknown>(async () => {
      value.get();
      throw new Error("async computed failure");
    });

    expect(() => derived.get()).toThrow("Computed signal calculations must be synchronous");
    await Promise.resolve();
  });
});
