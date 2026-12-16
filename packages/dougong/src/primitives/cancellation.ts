import { reportUnhandledError } from "./unhandled-error.js";
import { freezeAbortReason } from "./abort-reason.js";
import { assertSynchronous } from "./async-result.js";
import type { CancellationSignal } from "./cancellation-signal.js";
import { disposeSymbol } from "./disposal-runtime.js";

export interface CancellationSource extends Disposable {
  readonly signal: CancellationSignal;
  readonly abort: (reason?: unknown) => void;
}

type Listener = (reason: unknown) => unknown;

function notify(listener: Listener, reason: unknown) {
  assertSynchronous(listener(reason), "Abort listeners must be synchronous");
}

// A retained subscription holds its source only until delivery or explicit disposal.
class Subscription {
  #binding: { owner: Cancellation; listener: Listener } | undefined;

  constructor(owner: Cancellation, listener: Listener) {
    this.#binding = { owner, listener };
  }

  readonly handle = Object.freeze({
    [disposeSymbol]: () => {
      this.#binding?.owner.remove(this);
      this.#binding = undefined;
    },
  });

  deliver(reason: unknown) {
    const binding = this.#binding;
    this.#binding = undefined;
    if (binding) notify(binding.listener, reason);
  }
}

class Cancellation {
  #state: Set<Subscription> | { reason: unknown } = new Set();
  #links: Disposable[] | undefined;
  readonly signal: CancellationSignal;

  constructor() {
    const owner = this;
    this.signal = Object.freeze({
      get aborted() {
        return !(owner.#state instanceof Set);
      },
      get reason() {
        return owner.#state instanceof Set ? undefined : owner.#state.reason;
      },
      throwIfAborted() {
        if (!(owner.#state instanceof Set)) throw owner.#state.reason;
      },
      onAbort(listener: Listener) {
        if (typeof listener !== "function")
          throw new TypeError("Abort listener must be a function");
        if (!(owner.#state instanceof Set)) {
          notify(listener, owner.#state.reason);
          return Object.freeze({ [disposeSymbol]() {} });
        }
        const subscription = new Subscription(owner, listener);
        owner.#state.add(subscription);
        return subscription.handle;
      },
    } satisfies CancellationSignal);
  }

  remove(subscription: Subscription) {
    if (this.#state instanceof Set) this.#state.delete(subscription);
  }

  link(parent: CancellationSignal) {
    const link = parent.onAbort(this.abort);
    if (this.signal.aborted) link[disposeSymbol]();
    else (this.#links ??= []).push(link);
  }

  readonly disconnect = () => {
    const links = this.#links;
    this.#links = undefined;
    if (links) for (const link of links) link[disposeSymbol]();
  };

  readonly abort = (reason?: unknown) => {
    const pending = this.#state;
    if (!(pending instanceof Set)) return;
    if (reason === undefined) reason = freezeAbortReason();
    this.#state = { reason };
    this.disconnect();
    for (const subscription of pending) {
      try {
        subscription.deliver(reason);
      } catch (error) {
        // Listener failures must surface independently without interrupting teardown.
        reportUnhandledError(error);
      }
    }
  };
}

// Disposal ends propagation from the parents without cancelling already completed work.
export function createCancellation(...parents: readonly CancellationSignal[]): CancellationSource {
  const owner = new Cancellation();
  try {
    for (const parent of parents) {
      owner.link(parent);
      if (owner.signal.aborted) break;
    }
  } catch (error) {
    owner.disconnect();
    throw error;
  }
  return Object.freeze({
    signal: owner.signal,
    abort: owner.abort,
    [disposeSymbol]: owner.disconnect,
  } satisfies CancellationSource);
}
