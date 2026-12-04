import { asyncDisposeSymbol } from "./disposal-runtime.js";

export function asyncDisposerOf(handle: AsyncDisposable, message: string): () => PromiseLike<void> {
  const dispose = handle?.[asyncDisposeSymbol];
  if (typeof dispose !== "function") throw new TypeError(message);
  return () => Reflect.apply(dispose, handle, []);
}

export function assertListener(listener: unknown): asserts listener is () => void {
  if (typeof listener !== "function") {
    throw new TypeError("Signal subscriber must be a function");
  }
}
