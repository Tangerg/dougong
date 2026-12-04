import type { Readable } from "./readable.js";
import { assertListener } from "./protocol.js";
import { disposeSymbol } from "./disposal-runtime.js";
import { assertSynchronous, type SynchronousResult } from "./async-result.js";
import { NotificationQueue, type NotificationSubscription } from "./notification-queue.js";

declare const dougongSignal: unique symbol;

// Readable is the structural input protocol; a library signal is a frozen view of its node.
export interface ReadonlySignal<T> extends Readable<T> {
  readonly [dougongSignal]: true;
  readonly get: () => T;
  readonly subscribe: Readable<T>["subscribe"];
}

// Every derived view gains the brand here, after its ordinary members are checked.
export function readonlySignal<T>(
  view: Omit<ReadonlySignal<T>, typeof dougongSignal>,
): ReadonlySignal<T> {
  return Object.freeze(view) as ReadonlySignal<T>;
}

export interface Signal<T> extends ReadonlySignal<T> {
  readonly set: (value: T) => void;
}

type Listener = () => void;
type ListenerKind = "dependency" | "observer";
type ReactiveNode = {
  readonly version: number;
  subscribeInvalidation(listener: Listener): Disposable;
};

type Dependency = {
  version: number;
  subscription: Disposable | undefined;
};

// Synchronous collection avoids adding tracking context to every read; restore it before the calculation returns.
// A write is the only event that can invalidate a pure calculation, even when its graph is unobserved.
let writeVersion = 0;
const observers = new NotificationQueue("Reactive");
const invalidations = new NotificationQueue("Reactive dependency");
let activeSources: Set<ReactiveNode> | undefined;
// Insertion order is the active read path. Each entry names the inputs being validated or collected.
const refreshing = new Map<
  ComputedNode<unknown>,
  ReadonlyMap<ReactiveNode, Dependency> | ReadonlySet<ReactiveNode>
>();

function publish(subscriptions: ReadonlySet<NotificationSubscription>) {
  // Capture membership at the write, even inside a batch. Observers may run only after
  // the complete dependency graph has seen the invalidation.
  for (const subscription of subscriptions) subscription.enqueue();
  if (invalidations.flush()) observers.flush();
}

function subscribeSlot(
  listeners: Set<NotificationSubscription>,
  listener: Listener,
  kind: ListenerKind,
  onEmpty?: () => void,
): Disposable {
  assertListener(listener);
  if (kind === "dependency") return invalidations.subscribe(listeners, listener, onEmpty);
  return observers.subscribe(
    listeners,
    () => assertSynchronous(listener(), "Signal subscribers must be synchronous"),
    onEmpty,
  );
}

export function batch<T>(callback: () => SynchronousResult<T>): T {
  if (typeof callback !== "function") throw new TypeError("batch() expects a function");
  return observers.batch<T>(callback);
}

export function signal<T>(initialValue: T): Signal<T> {
  return new SignalNode(initialValue).view;
}

export function computed<T>(calculate: () => SynchronousResult<T>): ReadonlySignal<T> {
  if (typeof calculate !== "function") throw new TypeError("computed() expects a function");
  return new ComputedNode(calculate).view;
}

class SignalNode<T> implements ReactiveNode {
  readonly #listeners = new Set<NotificationSubscription>();
  #value: T;
  #version = 0;
  readonly view: Signal<T>;

  constructor(initialValue: T) {
    this.#value = initialValue;
    this.view = Object.freeze({
      get: () => {
        activeSources?.add(this);
        return this.#value;
      },
      set: (value: T) => this.#set(value),
      subscribe: (listener: Listener) => subscribeSlot(this.#listeners, listener, "observer"),
    } satisfies Omit<Signal<T>, typeof dougongSignal>) as Signal<T>;
  }

  get version() {
    return this.#version;
  }

  subscribeInvalidation(listener: Listener) {
    return subscribeSlot(this.#listeners, listener, "dependency");
  }

  #set(value: T) {
    if (activeSources) {
      throw new TypeError("Computed signal calculations cannot write signals");
    }
    if (Object.is(this.#value, value)) return;
    this.#value = value;
    this.#version = ++writeVersion;
    publish(this.#listeners);
  }
}

export type Outcome<T> =
  | { readonly outcome: "value"; readonly value: T }
  | { readonly outcome: "error"; readonly error: unknown };

// Two reads agree when they produced the identical value or threw the identical error.
export function sameOutcome<T>(left: Outcome<T>, right: Outcome<T>): boolean {
  return left.outcome === "value"
    ? right.outcome === "value" && Object.is(left.value, right.value)
    : right.outcome === "error" && Object.is(left.error, right.error);
}

// Unobserved computed nodes hold no subscriptions, so live sources cannot retain unused derived values.
class ComputedNode<T> implements ReactiveNode {
  readonly #calculate: () => T;
  readonly #listeners = new Set<NotificationSubscription>();
  readonly #dependencies = new Map<ReactiveNode, Dependency>();
  #result: Outcome<T> | undefined;
  #checkedAt = -1;
  #invalidatedAt = -1;
  #version = 0;

  readonly view: ReadonlySignal<T>;

  constructor(calculate: () => T) {
    this.#calculate = calculate;
    this.view = readonlySignal({
      get: () => this.#get(),
      subscribe: (listener: Listener) => this.#subscribe(listener),
    });
  }

  get version() {
    return this.#version;
  }

  refresh() {
    if (refreshing.has(this)) {
      if (activeSources) this.#collectCycleInputs(activeSources);
      throw new TypeError("Circular computed signal");
    }
    refreshing.set(this, this.#dependencies);
    try {
      this.#refresh();
    } finally {
      refreshing.delete(this);
    }
  }

  // A back edge cannot be subscribed to. Track the writable inputs that can break the cycle,
  // including cached edges that were being validated before a calculation read back into them.
  #collectCycleInputs(sources: Set<ReactiveNode>) {
    const inputs = new Set<ReactiveNode>();
    let inCycle = false;
    for (const [node, dependencies] of refreshing) {
      if (node === this) inCycle = true;
      if (inCycle) for (const input of dependencies.keys()) inputs.add(input);
    }
    for (const input of inputs) {
      if (input instanceof ComputedNode) {
        for (const source of input.#dependencies.keys()) inputs.add(source);
      } else sources.add(input);
    }
  }

  #get() {
    this.refresh();
    // Failed calculations still create dependencies; circular refresh must fail before adding a back edge.
    activeSources?.add(this);
    return this.#readResult();
  }

  #readResult(): T {
    const result = this.#result!;
    if (result.outcome === "error") throw result.error;
    return result.value;
  }

  subscribeInvalidation(listener: Listener) {
    return this.#subscribe(listener, "dependency");
  }

  #subscribe(listener: Listener, kind: ListenerKind = "observer"): Disposable {
    const wasUnobserved = this.#listeners.size === 0;
    const subscription = subscribeSlot(this.#listeners, listener, kind, () =>
      this.#detachDependencies(),
    );

    if (wasUnobserved || kind === "observer") {
      try {
        this.refresh();
        if (kind === "observer") this.#readResult();
        if (wasUnobserved) this.#attachDependencies();
      } catch (error) {
        subscription[disposeSymbol]();
        throw error;
      }
    }

    return subscription;
  }

  readonly #invalidate = () => {
    // A diamond shares one publication, but an unread cache must still forward later writes.
    if (this.#invalidatedAt === writeVersion) return;
    this.#invalidatedAt = writeVersion;
    publish(this.#listeners);
  };

  #detachDependencies() {
    for (const dependency of this.#dependencies.values()) {
      dependency.subscription?.[disposeSymbol]();
      dependency.subscription = undefined;
    }
  }

  #attachDependencies() {
    for (const [node, entry] of this.#dependencies) {
      entry.subscription ??= node.subscribeInvalidation(this.#invalidate);
    }
  }

  #refresh() {
    const current = this.#result;
    if (
      current &&
      this.#invalidatedAt <= this.#checkedAt &&
      (this.#checkedAt === writeVersion || !this.#dependenciesChanged())
    ) {
      this.#checkedAt = writeVersion;
      return;
    }

    const sources = new Set<ReactiveNode>();
    const next = this.#evaluate(sources);
    this.#reconcileDependencies(sources);

    if (!current || !sameOutcome(current, next)) this.#version++;
    this.#result = next;
    this.#checkedAt = writeVersion;
    if (this.#listeners.size) this.#attachDependencies();
  }

  #dependenciesChanged() {
    for (const [node, dependency] of this.#dependencies) {
      // An old edge may now be cyclic. Reevaluate the actual branch before recording a failure.
      if (node instanceof ComputedNode) {
        if (refreshing.has(node)) return true;
        node.refresh();
      }
      if (dependency.version !== node.version) return true;
    }
    return this.#invalidatedAt > this.#checkedAt;
  }

  #evaluate(sources: Set<ReactiveNode>): Outcome<T> {
    const previous = activeSources;
    refreshing.set(this, sources);
    activeSources = sources;

    try {
      const calculate = this.#calculate;
      const value = calculate();
      assertSynchronous(value, "Computed signal calculations must be synchronous");
      return { outcome: "value", value };
    } catch (error) {
      return { outcome: "error", error };
    } finally {
      activeSources = previous;
    }
  }

  #reconcileDependencies(sources: ReadonlySet<ReactiveNode>) {
    // Track dependencies on failure too so later source changes can recover the calculation.
    for (const [dependency, entry] of this.#dependencies) {
      if (sources.has(dependency)) continue;
      entry.subscription?.[disposeSymbol]();
      this.#dependencies.delete(dependency);
    }

    for (const node of sources) {
      const entry = this.#dependencies.get(node);
      if (entry) entry.version = node.version;
      else this.#dependencies.set(node, { version: node.version, subscription: undefined });
    }
  }
}
