import type { Host } from "dougong";
import { captureSynchronousDisposer } from "dougong/advanced";

// Closing drops the callback first, so a notification already queued for the subscription is inert.
export class HostObservation {
  #synchronize: (() => void) | undefined;
  #unsubscribe: (() => void) | undefined;

  constructor(source: Host["diagnostics"], changed: () => void) {
    const version = source?.version;
    const subscribe = source?.subscribe;
    if (typeof version !== "function" || typeof subscribe !== "function")
      throw new TypeError("Platform host diagnostics must implement version and subscribe");
    let previous = Reflect.apply(version, source, []);
    this.#synchronize = () => {
      const current = Reflect.apply(version, source, []);
      // A foreign version reader can reenter synchronization or close the binding.
      if (!this.#synchronize || current <= previous) return;
      const before = previous;
      previous = current;
      try {
        changed();
      } catch (error) {
        if (previous === current) previous = before;
        throw error;
      }
    };
    try {
      this.#unsubscribe = captureSynchronousDisposer(
        Reflect.apply(subscribe, source, [this.synchronize]),
        "Host.diagnostics.subscribe() must return a Disposable",
      );
    } catch (error) {
      this.#synchronize = undefined;
      throw error;
    }
    Object.freeze(this);
  }

  readonly synchronize = () => this.#synchronize?.();

  close() {
    this.#synchronize = undefined;
    const unsubscribe = this.#unsubscribe;
    this.#unsubscribe = undefined;
    unsubscribe?.();
  }
}
