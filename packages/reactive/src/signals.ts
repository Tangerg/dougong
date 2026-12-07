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
type ReactiveNode = {
  readonly version: number;
  attach(dependent: ComputedNode<unknown>): void;
  detach(dependent: ComputedNode<unknown>): void;
};

// Synchronous collection avoids adding tracking context to every read; restore it before the calculation returns.
// A write is the only event that can invalidate a pure calculation, even when its graph is unobserved.
let writeVersion = 0;
const observers = new NotificationQueue("Reactive");
let activeSources: Set<ReactiveNode> | undefined;
// Insertion order is the active read path. Each entry names the inputs being validated or collected.
const refreshing = new Map<
  ComputedNode<unknown>,
  ReadonlyMap<ReactiveNode, number> | ReadonlySet<ReactiveNode>
>();
// Invalidation is internal and cannot fail. Forwarding it breadth-first keeps a long chain off the stack.
const invalidated: ComputedNode<unknown>[] = [];
let invalidating = false;

function publish(
  subscribers: ReadonlySet<NotificationSubscription>,
  dependents: ReadonlySet<ComputedNode<unknown>>,
) {
  // Capture membership at the write, even inside a batch. Observers may run only after
  // the complete dependency graph has seen the invalidation.
  for (const subscription of subscribers) subscription.enqueue();
  for (const dependent of dependents) invalidated.push(dependent);
  if (invalidating) return;
  if (invalidated.length) {
    invalidating = true;
    for (let index = 0; index < invalidated.length; index++) invalidated[index]!.invalidate();
    invalidated.length = 0;
    invalidating = false;
  }
  observers.flush();
}

function subscribeObserver(
  subscribers: Set<NotificationSubscription>,
  listener: Listener,
  onEmpty?: () => void,
): Disposable {
  assertListener(listener);
  return observers.subscribe(
    subscribers,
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
  readonly #subscribers = new Set<NotificationSubscription>();
  readonly #dependents = new Set<ComputedNode<unknown>>();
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
      subscribe: (listener: Listener) => subscribeObserver(this.#subscribers, listener),
    } satisfies Omit<Signal<T>, typeof dougongSignal>) as Signal<T>;
  }

  get version() {
    return this.#version;
  }

  attach(dependent: ComputedNode<unknown>) {
    this.#dependents.add(dependent);
  }

  detach(dependent: ComputedNode<unknown>) {
    this.#dependents.delete(dependent);
  }

  #set(value: T) {
    if (activeSources) {
      throw new TypeError("Computed signal calculations cannot write signals");
    }
    if (Object.is(this.#value, value)) return;
    this.#value = value;
    this.#version = ++writeVersion;
    publish(this.#subscribers, this.#dependents);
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

// Unobserved computed nodes are attached to no source, so live sources cannot retain unused derived values.
class ComputedNode<T> implements ReactiveNode {
  readonly #calculate: () => T;
  readonly #subscribers = new Set<NotificationSubscription>();
  readonly #dependents = new Set<ComputedNode<unknown>>();
  // Each source maps to the version this calculation last read.
  readonly #dependencies = new Map<ReactiveNode, number>();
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

  get #observed() {
    return this.#subscribers.size > 0 || this.#dependents.size > 0;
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

  #subscribe(listener: Listener): Disposable {
    const wasUnobserved = !this.#observed;
    const subscription = subscribeObserver(this.#subscribers, listener, () => this.#release());
    try {
      this.refresh();
      this.#readResult();
      if (wasUnobserved) this.#attachDependencies();
    } catch (error) {
      subscription[disposeSymbol]();
      throw error;
    }
    return subscription;
  }

  // The first dependent makes this node observed, so its own sources must be validated and attached.
  attach(dependent: ComputedNode<unknown>) {
    const wasUnobserved = !this.#observed;
    this.#dependents.add(dependent);
    if (!wasUnobserved) return;
    try {
      this.refresh();
      this.#attachDependencies();
    } catch (error) {
      this.detach(dependent);
      throw error;
    }
  }

  detach(dependent: ComputedNode<unknown>) {
    if (this.#dependents.delete(dependent)) this.#release();
  }

  invalidate() {
    // A diamond shares one publication, but an unread cache must still forward later writes.
    if (this.#invalidatedAt === writeVersion) return;
    this.#invalidatedAt = writeVersion;
    publish(this.#subscribers, this.#dependents);
  }

  #release() {
    if (this.#observed) return;
    for (const node of this.#dependencies.keys()) node.detach(this);
  }

  #attachDependencies() {
    for (const node of this.#dependencies.keys()) node.attach(this);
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
    if (this.#observed) this.#attachDependencies();
  }

  #dependenciesChanged() {
    for (const [node, version] of this.#dependencies) {
      // An old edge may now be cyclic. Reevaluate the actual branch before recording a failure.
      if (node instanceof ComputedNode) {
        if (refreshing.has(node)) return true;
        node.refresh();
      }
      if (version !== node.version) return true;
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
    for (const node of this.#dependencies.keys()) {
      if (sources.has(node)) continue;
      node.detach(this);
      this.#dependencies.delete(node);
    }
    for (const node of sources) this.#dependencies.set(node, node.version);
  }
}
