import { captureReadable, type CapturedReadable, type Readable } from "./readable.js";
import { asyncDisposerOf, assertListener } from "./protocol.js";
import { disposeSymbol } from "./disposal-runtime.js";
import { runDeferred } from "./async-result.js";
import {
  batch,
  signalView,
  sameOutcome,
  assertEffectAllowed,
  SignalNode,
  type Outcome,
  type Signal,
} from "./signals.js";
import { combineFailures } from "./failures.js";

export interface BridgeOwner {
  readonly defer: (dispose: () => unknown) => AsyncDisposable;
}

const disposedBridgeMessage = "Readable bridge has been disposed";

class ReadableBridge<T> implements Disposable {
  #binding:
    | {
        readonly source: CapturedReadable<T>;
        readonly projection: SignalNode<Outcome<T> | undefined>;
      }
    | undefined;
  #release: (() => void) | undefined;
  #reading: symbol | undefined;
  #failure: { readonly value: unknown } | undefined;
  readonly view: Signal<T>;

  constructor(source: CapturedReadable<T>) {
    this.#binding = { source, projection: new SignalNode<Outcome<T> | undefined>(undefined) };
    this.view = signalView({
      get: () => {
        const state = this.#binding?.projection.view.get();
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
      if (!binding) throw new Error(disposedBridgeMessage);
      const release = binding.source.subscribe(() => this.#refresh());
      if (!this.#binding) {
        try {
          release();
        } catch (error) {
          this.#failure = { value: error };
        }
        throw new Error(disposedBridgeMessage);
      }
      this.#release = release;
      // Read once after attachment. Notifications during subscribe are covered by this read.
      this.#refresh();
      this.view.get();
    } catch (error) {
      // The synchronous factory unwinds the bridge; the owner's registration joins that same outcome.
      const release = releaseRegistration;
      if (release) void runDeferred(release).catch(() => undefined);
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
      if (!binding || !this.#release) return;
      assertEffectAllowed("refresh a bridge");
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
        const before = binding.projection.view.get();
        if (!before) binding.projection.reset(next);
        else binding.projection.set(sameOutcome(before, next) ? before : next);
      } finally {
        this.#reading = undefined;
      }
    });
  }

  #subscribe(listener: () => void): Disposable {
    const value = this.#binding?.projection.view;
    if (!value) throw new Error(disposedBridgeMessage);
    assertListener(listener);
    const subscription = value.subscribe(() => {
      // A batch may deliver termination later. Keep the slot until delivery or explicit withdrawal.
      if (!this.#binding) subscription[disposeSymbol]();
      return listener();
    });
    return subscription;
  }

  [disposeSymbol]() {
    const binding = this.#binding;
    if (!binding) return this.#checkRelease();
    assertEffectAllowed("dispose a bridge");
    // Revoke before notifying so reentrant cleanup cannot release the source twice.
    this.#binding = undefined;
    const errors: unknown[] = [];
    try {
      binding.projection.reset(undefined);
    } catch (error) {
      errors.push(error);
    }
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

export function bridge<T>(owner: BridgeOwner, source: Readable<T>): Signal<T> {
  assertEffectAllowed("create a bridge");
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
