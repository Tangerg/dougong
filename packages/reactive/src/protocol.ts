import { asyncDisposeSymbol, captureSynchronousDisposer } from "./disposal-runtime.js";
import type { SynchronousResult } from "./async-result.js";

export { asyncDisposeSymbol, disposeSymbol } from "./disposal-runtime.js";

export interface Readable<T> {
  get(): T;
  subscribe<Result>(listener: () => SynchronousResult<Result>): Disposable;
}

export interface CapturedReadable<T> {
  get(): T;
  subscribe(listener: () => void): () => void;
}

export function captureReadable<T>(source: Readable<T>, operation: string): CapturedReadable<T> {
  const get = source?.get;
  const subscribe = source?.subscribe;
  if (typeof get !== "function" || typeof subscribe !== "function")
    throw new TypeError(`${operation} expects a readable source`);
  return {
    get: () => Reflect.apply(get, source, []),
    subscribe: (listener) =>
      captureSynchronousDisposer(
        Reflect.apply(subscribe, source, [listener]),
        "Readable.subscribe() must return a Disposable",
      ),
  };
}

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
