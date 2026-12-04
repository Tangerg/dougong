import { captureReadable, type CapturedReadable, type Readable } from "./readable.js";
import { asyncDisposerOf, assertListener } from "./protocol.js";
import { disposeSymbol } from "./disposal-runtime.js";
import {
  batch,
  readonlySignal,
  sameOutcome,
  signal,
  type Outcome,
  type ReadonlySignal,
  type Signal,
} from "./signals.js";
import { combineFailures } from "./failures.js";

export interface BridgeOwner {
  readonly defer: (dispose: () => unknown) => AsyncDisposable;
}

const disposedBridgeMessage = "Readable bridge has been disposed";

class ReadableBridge<T> implements Disposable {
  #binding:
    | { readonly source: CapturedReadable<T>; readonly value: Signal<Outcome<T> | undefined> }
    | undefined;
  #release: (() => void) | undefined;
  #reading: symbol | undefined;
  #failure: { readonly value: unknown } | undefined;
  readonly view: ReadonlySignal<T>;

  constructor(source: CapturedReadable<T>) {
    this.#binding = {
      source,
      value: signal<Outcome<T> | undefined>({ outcome: "value", value: source.get() }),
    };
    this.view = readonlySignal({
      get: () => {
        const state = this.#binding?.value.get();
        if (!state) throw new Error(disposedBridgeMessage);
        if (state.outcome === "error") throw state.error;
        return state.value;
      },
      subscribe: (listener: () => void) => this.#subscribe(listener),
    });
  }

  start(defer: BridgeOwner["defer"]) {
    let attaching = true;
    let releaseRegistration: (() => PromiseLike<void>) | undefined;
    try {
      const cleanup = defer(() => {
        this[disposeSymbol]();
        // A synchronously revoked attachment may still return a subscription whose release fails.
        return attaching ? Promise.resolve().then(() => this.#checkRelease()) : undefined;
      });
      releaseRegistration = asyncDisposerOf(
        cleanup,
        "BridgeOwner.defer() must return an AsyncDisposable",
      );
      const binding = this.#binding;
      if (!binding?.value.get()) throw new Error(disposedBridgeMessage);
      const release = binding.source.subscribe(() => this.#refresh());
      if (!this.#binding?.value.get()) {
        try {
          release();
        } catch (error) {
          this.#failure = { value: error };
        }
        throw new Error(disposedBridgeMessage);
      }
      this.#release = release;
      // Re-read after subscription so a source change during attachment cannot be lost.
      this.#refresh();
      this.view.get();
    } catch (error) {
      // The synchronous factory unwinds the bridge; the owner's registration joins that same outcome.
      const release = releaseRegistration;
      if (release)
        void Promise.resolve()
          .then(() => release())
          .catch(() => undefined);
      throw error;
    } finally {
      attaching = false;
    }
  }

  #checkRelease() {
    if (this.#failure) throw this.#failure.value;
  }

  #refresh() {
    // Deliver subscribers outside foreign getters so a superseded read cannot swallow their errors.
    batch(() => {
      const binding = this.#binding;
      if (!binding) return;
      const before = binding.value.get();
      if (!before) return;
      // A foreign getter may deliver another notification before returning an obsolete value.
      const read = Symbol();
      this.#reading = read;
      try {
        let next: Outcome<T>;
        try {
          next = { outcome: "value", value: binding.source.get() };
        } catch (error) {
          next = { outcome: "error", error };
        }
        if (this.#reading !== read || this.#binding !== binding) return;
        if (sameOutcome(before, next)) return;
        binding.value.set(next);
      } finally {
        this.#reading = undefined;
      }
    });
  }

  #subscribe(listener: () => void): Disposable {
    const value = this.#binding?.value;
    if (!value?.get()) throw new Error(disposedBridgeMessage);
    assertListener(listener);
    const subscription = value.subscribe(() => {
      // A batch may deliver termination later. Keep the slot until delivery or explicit withdrawal.
      if (!this.#binding?.value.get()) subscription[disposeSymbol]();
      return listener();
    });
    return subscription;
  }

  [disposeSymbol]() {
    const value = this.#binding?.value;
    if (!value?.get()) return this.#checkRelease();
    const errors: unknown[] = [];
    try {
      value.set(undefined);
    } catch (error) {
      // A pure calculation may reject a write before it happens; ownership has not changed in that case.
      if (value.get()) throw error;
      errors.push(error);
    }
    // A retained terminal bridge must no longer root the computed graph that observed this signal.
    this.#binding = undefined;
    const release = this.#release;
    this.#release = undefined;
    try {
      release?.();
    } catch (error) {
      errors.push(error);
    }
    if (errors.length) {
      const failure = combineFailures(errors, "Readable bridge cleanup failed");
      this.#failure = { value: failure };
      throw failure;
    }
  }
}

export function bridge<T>(owner: BridgeOwner, source: Readable<T>): ReadonlySignal<T> {
  const defer = owner?.defer;
  if (typeof defer !== "function") throw new TypeError("bridge() expects a resource owner");
  const instance = new ReadableBridge(captureReadable(source, "bridge()"));
  try {
    instance.start((cleanup) => Reflect.apply(defer, owner, [cleanup]));
    return instance.view;
  } catch (error) {
    try {
      instance[disposeSymbol]();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "Readable bridge construction failed");
    }
    throw error;
  }
}
