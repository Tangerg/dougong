import type { Host } from "dougong";
import { captureSynchronousDisposer } from "dougong/advanced";

// Closing drops the callback first, so a notification already queued for the subscription is inert.
export class HostObservation {
  #synchronize: (() => void) | undefined;
  #unsubscribe: (() => void) | undefined;

  constructor(source: Host["diagnostics"], synchronize: () => void) {
    this.#synchronize = synchronize;
    try {
      this.#unsubscribe = captureSynchronousDisposer(
        source.subscribe(this.synchronize),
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
