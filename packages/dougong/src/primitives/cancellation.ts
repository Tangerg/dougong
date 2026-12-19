import { freezeAbortReason } from "./abort-reason.js";
import { assertSynchronous } from "./async-result.js";
import type { CancellationSignal as SignalProtocol } from "./cancellation-signal.js";
import { disposeSymbol } from "./disposal-runtime.js";
import { reportUnhandledError } from "./unhandled-error.js";

export interface CancellationSource extends Disposable {
  readonly signal: CancellationSignal;
  readonly abort: (reason?: unknown) => void;
}

export let abortCancellations: (sources: readonly CancellationSource[], reason: unknown) => void;

type Listener = (reason: unknown) => unknown;

function notify(listener: Listener, reason: unknown) {
  assertSynchronous(listener(reason), "Abort listeners must be synchronous");
}

// A retained subscription holds its source only until delivery or explicit disposal.
class Subscription {
  #binding: { listener: Listener; remove: (entry: Subscription) => void } | undefined;

  constructor(listener: Listener, remove: (entry: Subscription) => void) {
    this.#binding = { listener, remove };
  }

  readonly handle = Object.freeze({
    [disposeSymbol]: () => {
      this.#binding?.remove(this);
      this.#binding = undefined;
    },
  });

  deliver(reason: unknown) {
    const binding = this.#binding;
    this.#binding = undefined;
    if (binding) notify(binding.listener, reason);
  }
}

class CancellationSignal implements SignalProtocol {
  #state: Set<Subscription | CancellationSignal> | { reason: unknown } = new Set();
  #parents: readonly CancellationSignal[] | undefined;

  private constructor() {
    Object.freeze(this);
  }

  // The public signal exposes its constructor. Keep the authority to cancel a set of roots
  // inside Core, where callers must hold the sources.
  static {
    abortCancellations = (sources, reason) =>
      CancellationSignal.#abort(
        sources.map((source) => source.signal),
        reason,
      );
  }

  static require(signal: CancellationSignal) {
    if (typeof signal !== "object" || signal === null || !(#state in signal))
      throw new TypeError("Expected a Dougong cancellation signal");
    return signal;
  }

  static create(...parents: readonly CancellationSignal[]): CancellationSource {
    for (const parent of parents) requireCancellationSignal(parent);
    const signal = new CancellationSignal();
    const cancelled = parents.find((parent) => parent.aborted);
    if (cancelled) signal.#state = cancelled.#state;
    else if (parents.length) {
      signal.#parents = parents;
      for (const parent of parents) {
        if (parent.#state instanceof Set) parent.#state.add(signal);
      }
    }
    return Object.freeze({
      signal,
      abort: (reason?: unknown) => {
        if (!signal.aborted) CancellationSignal.#abort([signal], reason);
      },
      [disposeSymbol]: () => signal.#disconnect(),
    } satisfies CancellationSource);
  }

  get aborted() {
    return !(this.#state instanceof Set);
  }

  get reason() {
    return this.#state instanceof Set ? undefined : this.#state.reason;
  }

  readonly throwIfAborted = () => {
    if (!(this.#state instanceof Set)) throw this.#state.reason;
  };

  readonly onAbort: SignalProtocol["onAbort"] = (listener: Listener) => {
    if (typeof listener !== "function") throw new TypeError("Abort listener must be a function");
    if (!(this.#state instanceof Set)) {
      notify(listener, this.#state.reason);
      return Object.freeze({ [disposeSymbol]() {} });
    }
    const subscription = new Subscription(listener, this.#remove);
    this.#state.add(subscription);
    return subscription.handle;
  };

  readonly #remove = (entry: Subscription | CancellationSignal) => {
    if (this.#state instanceof Set) this.#state.delete(entry);
  };

  #disconnect() {
    if (!this.#parents) return;
    for (const parent of this.#parents) parent.#remove(this);
    this.#parents = undefined;
  }

  static #abort(pending: CancellationSignal[], reason: unknown) {
    const cancelled = { reason: reason === undefined ? freezeAbortReason() : reason };
    // Publish the whole reachable graph before any observer can cancel a competing parent.
    const listeners: Subscription[] = [];
    for (const signal of pending) {
      const entries = signal.#state;
      if (!(entries instanceof Set)) continue;
      signal.#state = cancelled;
      signal.#disconnect();
      for (const entry of entries) {
        if (entry instanceof Subscription) listeners.push(entry);
        else pending.push(entry);
      }
    }
    for (const subscription of listeners) {
      try {
        subscription.deliver(cancelled.reason);
      } catch (error) {
        reportUnhandledError(error);
      }
    }
  }
}

Object.freeze(CancellationSignal.prototype);
export type { CancellationSignal };
export const createCancellation = CancellationSignal.create;
export const requireCancellationSignal = CancellationSignal.require;
