import type { Outcome } from './source-reader.js';
import type { Readable } from './readable.js';
import { assertSynchronous, type SynchronousResult } from './async-result.js';
import { NotificationQueue, type Subscribers } from './notification-queue.js';

declare const dougongSignal: unique symbol;

// Readable is the structural input protocol; a library signal is a frozen view of its node.
export interface Signal<T> extends Readable<T> {
  readonly [dougongSignal]: true;
  readonly get: () => T;
  readonly subscribe: Readable<T>['subscribe'];
}

// Every signal view gains the brand here, after its ordinary members are checked.
export function signalView<T, Rights extends object = object>(
  view: Omit<Signal<T>, typeof dougongSignal> & Rights,
): Signal<T> & Rights {
  return Object.freeze(view) as Signal<T> & Rights;
}

type Listener = () => void;
type Dependents = Set<ComputedNode<unknown>>;
type ReactiveNode = {
  readonly version: number;
  dependents: Dependents | undefined;
};

interface Dependency {
  readonly source: ReactiveNode;
  version: number;
}

// All writes land before any derived value is evaluated. A changed result
// schedules only its direct consumers, never the entire reachable graph.
let writeVersion = 0;
const observers = new NotificationQueue<Updates>('Reactive');

class Updates {
  staged: SignalNode<unknown>[] | undefined;
  dirty: ComputedNode<unknown>[] | undefined;

  commit() {
    if (this.staged) {
      for (const source of this.staged) source.commitStaged();
    }
    if (this.dirty) ComputedNode.settle(this.dirty);
  }
}

function pendingUpdates() {
  return (observers.pending ??= new Updates());
}

let activeCalculation: ComputedNode<unknown> | undefined;
const readPath: ComputedNode<unknown>[] = [];

// A calculation may be replayed or abandoned. It has no lifetime to own effects.
export function assertEffectAllowed(operation: string) {
  if (activeCalculation) throw new TypeError(`Computed signal calculations cannot ${operation}`);
}

function captureListener(listener: Listener): Listener {
  assertEffectAllowed('subscribe');
  if (typeof listener !== 'function') throw new TypeError('Signal subscriber must be a function');
  return () => assertSynchronous(listener(), 'Signal subscribers must be synchronous');
}

export function batch<T>(callback: () => SynchronousResult<T>): T {
  if (typeof callback !== 'function') throw new TypeError('batch() expects a function');
  return observers.batch<T>(callback);
}

export function signal<T>(initialValue: T): readonly [source: Signal<T>, set: (value: T) => void] {
  const node = new SignalNode(initialValue);
  return Object.freeze([node.view, (value: T) => node.set(value)] as const);
}

export function computed<T>(calculate: () => SynchronousResult<T>): Signal<T> {
  if (typeof calculate !== 'function') throw new TypeError('computed() expects a function');
  return new ComputedNode(calculate).view;
}

const noWrite = Symbol();

export class SignalNode<T> implements ReactiveNode {
  #subscribers: Subscribers | undefined;
  dependents: Dependents | undefined;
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
      subscribe: (listener: Listener) => {
        const notify = captureListener(listener);
        this.#subscribers ??= observers.subscribers(() => {
          this.#subscribers = undefined;
        });
        return this.#subscribers.subscribe(notify);
      },
    });
  }

  get version() {
    return this.#version;
  }

  set(value: T) {
    assertEffectAllowed('write signals');
    if (observers.batching) {
      if (this.#staged === noWrite) (pendingUpdates().staged ??= []).push(this);
      this.#staged = value;
      return;
    }
    this.publishNow(value);
  }

  commitStaged() {
    const value = this.#staged;
    this.#staged = noWrite;
    if (value !== noWrite) this.#publish(value);
  }

  // A disposed bridge must become unreadable at once, even inside a batch.
  publishNow(value: T) {
    this.#staged = noWrite;
    if (this.#publish(value)) observers.flush();
  }

  // The return value says whether there is work for the notification queue.
  #publish(value: T) {
    if (Object.is(this.#value, value)) return false;
    this.#value = value;
    this.#version = ++writeVersion;
    if (!this.#subscribers && !this.dependents) return false;
    this.#subscribers?.enqueue();
    if (this.dependents) ComputedNode.invalidate(this.dependents);
    return true;
  }
}

// Two reads agree when they produced the identical value or threw the identical error.
export function sameOutcome<T>(left: Outcome<T>, right: Outcome<T>): boolean {
  return left.outcome === 'value'
    ? right.outcome === 'value' && Object.is(left.value, right.value)
    : right.outcome === 'error' && Object.is(left.error, right.error);
}

// Unobserved computed nodes are attached to no source, so live sources cannot retain unused derived values.
class ComputedNode<T> implements ReactiveNode {
  readonly #calculate: () => T;
  #subscribers: Subscribers | undefined;
  dependents: Dependents | undefined;
  #dependencies: Dependency[] = [];
  #hasComputedInput = false;
  // The first changed input schedules the node. If all inputs published,
  // every cached child has already settled, even in a dense graph.
  #changedInputs = 0;
  #inputIndex = -1;
  #caller: ComputedNode<unknown> | undefined;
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
    return this.#subscribers !== undefined || this.dependents !== undefined;
  }

  get #current() {
    // Outside propagation every observed branch has already settled.
    return this.#checkedAt === writeVersion || (!observers.pending?.dirty && this.#observed);
  }

  #refresh() {
    if (this.#current) return;
    if (this.#collecting >= 0) {
      this.#collectCycleInputs(activeCalculation!);
      throw new TypeError('Circular computed signal');
    }
    // A cached edge can disappear or reverse. Only a second entry into
    // an executing calculation constitutes a cycle.
    if (!this.#result || this.#inputIndex >= 0 || this.#readyToRun) {
      this.#recalculate();
      return;
    }
    const depth = readPath.length;
    this.#beginRead();
    try {
      while (readPath.length > depth) {
        const node = readPath[readPath.length - 1]!;
        if (node.#checkedAt !== writeVersion) {
          const next = node.#nextInput();
          if (next) {
            next.#beginRead();
            continue;
          }
          if (node.#changedInputs) node.#recalculate();
          else node.#checkedAt = writeVersion;
        }
        node.#inputIndex = -1;
        readPath.pop();
      }
    } finally {
      while (readPath.length > depth) readPath.pop()!.#inputIndex = -1;
    }
  }

  get #readyToRun() {
    return (
      this.#changedInputs > 0
      && (!this.#hasComputedInput
        || this.#changedInputs === this.#dependencies.length
        || activeCalculation !== undefined)
    );
  }

  #nextInput(): ComputedNode<unknown> | undefined {
    // All writable inputs have already notified their observed consumers before settlement.
    if (!this.#hasComputedInput && this.#observed) return undefined;
    // At the root, visit cached children bottom-up even if an early input
    // changed. Inside user code, only follow the still-valid prefix: an
    // abandoned branch may now depend on the running caller.
    while (this.#inputIndex < this.#dependencies.length) {
      if (this.#readyToRun) break;
      const { source, version } = this.#dependencies[this.#inputIndex]!;
      if (source instanceof ComputedNode && !source.#current) {
        if (source.#inputIndex < 0 && source.#collecting < 0) return source;
        this.#changedInputs = 1;
        break;
      }
      if (!this.#changedInputs && source.version !== version) this.#changedInputs = 1;
      this.#inputIndex++;
    }
    return undefined;
  }

  #beginRead() {
    this.#inputIndex = 0;
    readPath.push(this);
  }

  // Only executing calculations form a cycle. Its writable inputs let the
  // interrupted read recover without installing a permanent back edge.
  #collectCycleInputs(consumer: ComputedNode<unknown>) {
    const inputs = new Set<ReactiveNode>();
    for (let node = consumer; ; node = node.#caller!) {
      inputs.add(node);
      if (node === this) break;
    }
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
    if (activeCalculation) {
      activeCalculation.#hasComputedInput = true;
      activeCalculation.track(this);
    }
    return this.#readResult();
  }

  #readResult(): T {
    const result = this.#result!;
    if (result.outcome === 'error') throw result.error;
    return result.value;
  }

  #subscribe(listener: Listener): Disposable {
    const notify = captureListener(listener);
    this.#refresh();
    this.#readResult();
    if (!this.#observed) this.#observeSources(true);
    this.#subscribers ??= observers.subscribers(() => {
      this.#subscribers = undefined;
      if (!this.dependents) this.#observeSources(false);
    });
    return this.#subscribers.subscribe(notify);
  }

  static invalidate(dependents: Dependents) {
    for (const node of dependents) {
      if (node.#checkedAt === writeVersion) continue;
      if (++node.#changedInputs === 1) (pendingUpdates().dirty ??= []).push(node);
    }
  }

  static settle(dirty: ComputedNode<unknown>[]) {
    for (const node of dirty) {
      // A dependency actually changed. Earlier pulls may already have
      // refreshed this node, or removed its last observer.
      if (node.#changedInputs && node.#observed) node.#refresh();
    }
  }

  // The current read established the source graph. Only a first or last observer changes
  // which upstream nodes need to receive invalidations.
  #observeSources(observe: boolean, source?: ReactiveNode) {
    const pending: ComputedNode<unknown>[] = [];
    const update = (consumer: ComputedNode<unknown>, source: ReactiveNode) => {
      if (observe) {
        if (source instanceof ComputedNode && !source.#observed) pending.push(source);
        (source.dependents ??= new Set()).add(consumer);
      } else if (source.dependents?.delete(consumer) && !source.dependents.size) {
        source.dependents = undefined;
        if (source instanceof ComputedNode && !source.#observed) pending.push(source);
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
    if (!inputs.length && !this.#positions) {
      inputs.push({ source, version: source.version });
      this.#collecting++;
      return;
    }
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
    this.#caller = activeCalculation;
    const previousCount = this.#dependencies.length;
    this.#collecting = 0;
    this.#hasComputedInput = false;
    activeCalculation = this;
    let next: Outcome<T>;
    try {
      const calculate = this.#calculate;
      const value = calculate();
      assertSynchronous(value, 'Computed signal calculations must be synchronous');
      next = { outcome: 'value', value };
    } catch (error) {
      next = { outcome: 'error', error };
    } finally {
      activeCalculation = this.#caller;
      this.#caller = undefined;
    }
    this.#finishCollection(previousCount);
    this.#changedInputs = 0;
    this.#checkedAt = writeVersion;
    if (!this.#result || !sameOutcome(this.#result, next)) {
      this.#version = writeVersion;
      this.#result = next;
      this.#subscribers?.enqueue();
      if (this.dependents) ComputedNode.invalidate(this.dependents);
    }
  }

  #finishCollection(previousCount: number) {
    // Link the settled prefix first. Switching branches must not tear down and
    // rebuild every upstream subscription that both branches still share.
    if (this.#dependencies.length > previousCount && this.#observed) {
      for (let index = 0; index < this.#collecting; index++) {
        const { source } = this.#dependencies[index]!;
        if (!source.dependents?.has(this)) this.#observeSources(true, source);
      }
    }
    while (this.#dependencies.length > this.#collecting) {
      const { source } = this.#dependencies.pop()!;
      this.#positions?.delete(source);
      if (this.#observed) this.#observeSources(false, source);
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
