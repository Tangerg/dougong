import { disposeSymbol } from "./disposal-runtime.js";
import { requireCancellationSignal, type CancellationSignal } from "./cancellation.js";
import { onPromiseSettlement } from "./async-result.js";

export class SerialQueue {
  readonly #pending = new Set<() => Promise<void>>();
  #draining = false;

  // A barrier observes only the commands already submitted, even if another command arrives later.
  settled(): Promise<void> {
    return this.run(() => undefined).then(() => undefined);
  }

  run<T>(operation: () => T | PromiseLike<T>, signal?: CancellationSignal): Promise<Awaited<T>> {
    if (typeof operation !== "function") {
      throw new TypeError("SerialQueue operation must be a function");
    }
    if (signal !== undefined && requireCancellationSignal(signal).aborted)
      return Promise.reject(signal.reason);
    const result = Promise.withResolvers<Awaited<T>>();
    const settled = result.promise.then(
      () => undefined,
      () => undefined,
    );
    const start = () => {
      subscription?.[disposeSymbol]();
      try {
        onPromiseSettlement(Promise.resolve(operation()), result.resolve, result.reject);
      } catch (error) {
        result.reject(error);
      }
      return settled;
    };
    const subscription = signal?.onAbort((reason) => {
      this.#pending.delete(start);
      result.reject(reason);
    });
    this.#pending.add(start);
    if (!this.#draining) {
      this.#draining = true;
      void Promise.resolve().then(() => this.#drain());
    }
    return result.promise;
  }

  async #drain() {
    for (const start of this.#pending) {
      this.#pending.delete(start);
      await start();
    }
    this.#draining = false;
  }
}
