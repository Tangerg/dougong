import { captureReadable, type CapturedReadable, type Readable } from "./readable.js";
import { asyncDisposerOf, assertListener, failAttachment } from "./protocol.js";
import { disposeSymbol } from "./disposal-runtime.js";
import {
  batch,
  signalView,
  sameOutcome,
  assertEffectAllowed,
  SignalNode,
  type Signal,
} from "./signals.js";
import { SourceReader, type Outcome } from "./source-reader.js";
import { combineFailures } from "./failures.js";

export interface BridgeOwner {
  readonly defer: (dispose: () => unknown) => AsyncDisposable;
}

const disposedBridgeMessage = "Readable bridge has been disposed";

class ReadableBridge<T> {
  #binding:
    | {
        readonly source: CapturedReadable<T>;
        readonly projection: SignalNode<Outcome<T> | undefined>;
      }
    | undefined;
  #release: (() => void) | undefined;
  readonly #reader = new SourceReader();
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
        this.#revoke();
        // A synchronously revoked attachment may still return a subscription whose release fails.
        return attaching
          ? Promise.resolve().then(() => this.#checkRelease())
          : this.#checkRelease();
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
      this.#revoke();
      failAttachment(
        "Readable bridge construction failed",
        error,
        this.#failure ? [this.#failure.value] : [],
        releaseRegistration,
      );
    } finally {
      attaching = false;
    }
  }

  #checkRelease() {
    if (this.#failure) throw this.#failure.value;
  }

  #refresh() {
    const binding = this.#binding;
    if (!binding || !this.#release) return;
    assertEffectAllowed("refresh a bridge");
    if (!this.#reader.invalidate()) return;
    // Revocation inside a getter must deliver terminal errors outside that getter.
    batch(() => {
      const next = this.#reader.read(binding.source.get, () => this.#binding === binding);
      if (!next) return;
      const before = binding.projection.view.get();
      if (!before) binding.projection.publishNow(next);
      else binding.projection.set(sameOutcome(before, next) ? before : next);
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

  #revoke() {
    const binding = this.#binding;
    if (!binding) return;
    assertEffectAllowed("dispose a bridge");
    // Revoke before notifying so reentrant cleanup cannot release the source twice.
    this.#binding = undefined;
    const errors: unknown[] = [];
    try {
      binding.projection.publishNow(undefined);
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
    if (errors.length)
      this.#failure = { value: combineFailures(errors, "Readable bridge cleanup failed") };
  }
}

export function bridge<T>(owner: BridgeOwner, source: Readable<T>): Signal<T> {
  assertEffectAllowed("create a bridge");
  const defer = owner?.defer;
  if (typeof defer !== "function") throw new TypeError("bridge() expects a resource owner");
  const instance = new ReadableBridge(captureReadable(source, "bridge()"));
  instance.start((cleanup) => Reflect.apply(defer, owner, [cleanup]));
  return instance.view;
}
