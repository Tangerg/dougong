import type { Readable } from "./readable.js";
import { assertListener } from "./protocol.js";
import { assertSynchronous, type SynchronousResult } from "./async-result.js";
import { NotificationQueue } from "./notification-queue.js";

declare const dougongSignal: unique symbol;

// Readable is the structural input protocol; a library signal is a frozen view of its node.
export interface Signal<T> extends Readable<T> {
  readonly [dougongSignal]: true;
  readonly get: () => T;
  readonly subscribe: Readable<T>["subscribe"];
}

// Every signal view gains the brand here, after its ordinary members are checked.
export function signalView<T>(view: Omit<Signal<T>, typeof dougongSignal>): Signal<T> {
  return Object.freeze(view) as Signal<T>;
}

type Listener = () => void;
type ReactiveNode = {
  readonly version: number;
  readonly dependents: Set<ComputedNode<unknown>>;
};

interface Dependency {
  readonly source: ReactiveNode;
  version: number;
}

// Synchronous collection avoids adding tracking context to every read; restore it before the calculation returns.
// A write is the only event that can invalidate a pure calculation, even when its graph is unobserved.
let writeVersion = 0;
const observers = new NotificationQueue("Reactive");
let activeCalculation: ComputedNode<unknown> | undefined;
// Each frame validates cached inputs in read order until the calculation needs to run again.
const readPath: ComputedNode<unknown>[] = [];

// A calculation may be replayed or abandoned. It has no lifetime to own effects.
export function assertEffectAllowed(operation: string) {
  if (activeCalculation) throw new TypeError(`Computed signal calculations cannot ${operation}`);
}

function captureListener(listener: Listener): Listener {
  assertEffectAllowed("subscribe");
  assertListener(listener);
  return () => assertSynchronous(listener(), "Signal subscribers must be synchronous");
}

export function batch<T>(callback: () => SynchronousResult<T>): T {
  if (typeof callback !== "function") throw new TypeError("batch() expects a function");
  return observers.batch<T>(callback);
}

export function signal<T>(initialValue: T): readonly [source: Signal<T>, set: (value: T) => void] {
  const node = new SignalNode(initialValue);
  return Object.freeze([node.view, (value: T) => node.set(value)] as const);
}

export function computed<T>(calculate: () => SynchronousResult<T>): Signal<T> {
  if (typeof calculate !== "function") throw new TypeError("computed() expects a function");
  return new ComputedNode(calculate).view;
}

const noWrite = Symbol();

export class SignalNode<T> implements ReactiveNode {
  readonly #subscribers = observers.subscribers();
  readonly dependents = new Set<ComputedNode<unknown>>();
  #value: T;
  #staged: T | typeof noWrite = noWrite;
  #version = 0;
  readonly view: Signal<T>;

  constructor(initialValue: T) {
    this.#value = initialValue;
    this.view = signalView({
      get: () => {
        activeCalculation?.track(this);
        return this.#value;
      },
      subscribe: (listener: Listener) => this.#subscribers.subscribe(captureListener(listener)),
    });
  }

  get version() {
    return this.#version;
  }

  set(value: T) {
    assertEffectAllowed("write signals");
    if (observers.batching) {
      if (this.#staged === noWrite) observers.stage(this);
      this.#staged = value;
      return;
    }
    this.#publish(value);
    observers.flush();
  }

  commit() {
    const value = this.#staged;
    this.#staged = noWrite;
    if (value !== noWrite) this.#publish(value);
  }

  // A bridge must be readable when returned and inaccessible as soon as its owner exits.
  reset(value: T) {
    this.#staged = noWrite;
    this.#publish(value);
    observers.flush();
  }

  #publish(value: T) {
    if (Object.is(this.#value, value)) return;
    this.#value = value;
    this.#version = ++writeVersion;
    this.#subscribers.enqueue();
    if (this.dependents.size) ComputedNode.invalidateFrom(this);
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
  readonly #subscribers = observers.subscribers(() => {
    if (!this.dependents.size) this.#observeSources(false);
  });
  readonly dependents = new Set<ComputedNode<unknown>>();
  #dependencies: Dependency[] = [];
  #inputIndex = -1;
  // The prefix contains this calculation's reads. An index into the same
  // array lets repeated or reordered reads reuse their existing edges.
  #collecting = -1;
  #positions: Map<ReactiveNode, number> | undefined;
  #result: Outcome<T> | undefined;
  #checkedAt: number | undefined;
  #version = 0;

  readonly view: Signal<T>;

  constructor(calculate: () => T) {
    this.#calculate = calculate;
    this.view = signalView({
      get: () => this.#get(),
      subscribe: (listener: Listener) => this.#subscribe(listener),
    });
  }

  get version() {
    return this.#version;
  }

  get #observed() {
    return this.#subscribers.members !== undefined || this.dependents.size > 0;
  }

  get #current() {
    return this.#checkedAt !== undefined && (this.#observed || this.#checkedAt === writeVersion);
  }

  #refresh() {
    if (this.#inputIndex >= 0) {
      if (activeCalculation) this.#collectCycleInputs(activeCalculation);
      throw new TypeError("Circular computed signal");
    }
    if (this.#current) return;
    const depth = readPath.length;
    this.#beginRead();
    try {
      while (readPath.length > depth) {
        const node = readPath[readPath.length - 1]!;
        const input = node.#dependencies[node.#inputIndex];
        if (input) {
          const { source, version } = input;
          const computed = source instanceof ComputedNode ? source : undefined;
          // A cached edge into this path may have disappeared. Evaluate the actual branch.
          if (!computed || computed.#inputIndex < 0) {
            if (computed && !computed.#current) {
              computed.#beginRead();
              continue;
            }
            if (source.version === version) {
              node.#inputIndex++;
              continue;
            }
          }
        }
        if (input || !node.#result) node.#recalculate();
        node.#checkedAt = writeVersion;
        node.#inputIndex = -1;
        readPath.pop();
      }
    } finally {
      while (readPath.length > depth) readPath.pop()!.#inputIndex = -1;
    }
  }

  #beginRead() {
    this.#inputIndex = 0;
    readPath.push(this);
  }

  // A back edge cannot be subscribed to. Track the writable inputs that can break the cycle,
  // including cached edges that were being validated before a calculation read back into them.
  #collectCycleInputs(consumer: ComputedNode<unknown>) {
    const inputs = new Set<ReactiveNode>(readPath.slice(readPath.indexOf(this)));
    for (const input of inputs) {
      if (input instanceof ComputedNode) {
        const count = input.#collecting < 0 ? input.#dependencies.length : input.#collecting;
        for (let index = 0; index < count; index++) inputs.add(input.#dependencies[index]!.source);
      } else consumer.track(input);
    }
  }

  #get() {
    this.#refresh();
    // Failed calculations still create dependencies; circular refresh must fail before adding a back edge.
    activeCalculation?.track(this);
    return this.#readResult();
  }

  #readResult(): T {
    const result = this.#result!;
    if (result.outcome === "error") throw result.error;
    return result.value;
  }

  #subscribe(listener: Listener): Disposable {
    const notify = captureListener(listener);
    this.#refresh();
    this.#readResult();
    if (!this.#observed) this.#observeSources(true);
    let delivered = this.#version;
    return this.#subscribers.subscribe(() => {
      this.#refresh();
      if (delivered === this.#version) return;
      delivered = this.#version;
      notify();
    });
  }

  static invalidateFrom(source: ReactiveNode) {
    // Mark on discovery so converging paths never put the same branch into the
    // worklist twice. Leaves need only their notification slot.
    const branches = [source];
    for (const branch of branches) {
      for (const node of branch.dependents) {
        if (node.#checkedAt === undefined) continue;
        node.#checkedAt = undefined;
        node.#subscribers.enqueue();
        if (node.dependents.size) branches.push(node);
      }
    }
  }

  // The current read established the source graph. Only a first or last observer changes
  // which upstream nodes need to receive invalidations.
  #observeSources(observe: boolean, source?: ReactiveNode) {
    const pending: ComputedNode<unknown>[] = [];
    const update = (consumer: ComputedNode<unknown>, source: ReactiveNode) => {
      if (observe) {
        if (source instanceof ComputedNode && !source.#observed) pending.push(source);
        source.dependents.add(consumer);
      } else if (
        source.dependents.delete(consumer) &&
        source instanceof ComputedNode &&
        !source.#observed
      ) {
        pending.push(source);
      }
    };
    if (source) update(this, source);
    else pending.push(this);
    for (const node of pending) for (const { source } of node.#dependencies) update(node, source);
  }

  track(source: ReactiveNode) {
    const index = this.#collecting;
    const input = this.#dependencies[index];
    if (input?.source === source) {
      input.version = source.version;
      this.#collecting++;
      return;
    }
    if (index && this.#dependencies[index - 1]!.source === source) return;
    this.#placeSource(source);
  }

  #placeSource(source: ReactiveNode) {
    const inputs = this.#dependencies;
    if (!this.#positions) {
      this.#positions = new Map();
      for (let position = 0; position < inputs.length; position++)
        this.#positions.set(inputs[position]!.source, position);
    }
    const index = this.#collecting;
    const previous = this.#positions.get(source);
    if (previous !== undefined && previous < index) return;

    // Move the displaced edge to the unread suffix. A later read in this
    // calculation can still reclaim it without dropping its subscription.
    const reused = previous === undefined ? undefined : inputs[previous];
    const displaced = inputs[index];
    if (displaced) {
      const target = previous ?? inputs.length;
      inputs[target] = displaced;
      this.#positions.set(displaced.source, target);
    }
    this.#positions.set(source, index);
    if (reused) {
      reused.version = source.version;
      inputs[index] = reused;
    } else {
      inputs[index] = { source, version: source.version };
    }
    this.#collecting++;
  }

  #recalculate() {
    const previous = activeCalculation;
    const previousCount = this.#dependencies.length;
    this.#collecting = 0;
    activeCalculation = this;
    let next: Outcome<T>;
    try {
      const calculate = this.#calculate;
      const value = calculate();
      assertSynchronous(value, "Computed signal calculations must be synchronous");
      next = { outcome: "value", value };
    } catch (error) {
      next = { outcome: "error", error };
    } finally {
      activeCalculation = previous;
    }
    this.#finishCollection(previousCount);
    if (!this.#result || !sameOutcome(this.#result, next)) {
      this.#version++;
      this.#result = next;
    }
  }

  #finishCollection(previousCount: number) {
    // Reverse edges change only after the read has settled. Link new inputs
    // after detaching the old ones so nested calculations see a complete graph.
    const added = this.#dependencies.length > previousCount;
    while (this.#dependencies.length > this.#collecting) {
      const { source } = this.#dependencies.pop()!;
      this.#positions?.delete(source);
      if (this.#observed) this.#observeSources(false, source);
    }
    if (added && this.#observed) {
      for (const { source } of this.#dependencies) {
        if (!source.dependents.has(this)) this.#observeSources(true, source);
      }
    }
    this.#collecting = -1;
    if (!this.#result) {
      // Most graphs keep their original read order. Retain a compact input
      // array and rebuild the index only if a later read diverges.
      this.#dependencies = this.#dependencies.slice();
      this.#positions = undefined;
    }
  }
}
