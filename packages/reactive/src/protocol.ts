import { asyncDisposeSymbol, disposeSymbol } from "./disposal-runtime.js";
import type { SynchronousResult } from "./async-result.js";

export { asyncDisposeSymbol, disposeSymbol } from "./disposal-runtime.js";

export interface Disposable {
  [Symbol.dispose](): void;
}

export interface AsyncDisposable {
  [Symbol.asyncDispose](): PromiseLike<void>;
}

export interface Readable<T> {
  get(): T;
  subscribe<Result>(listener: () => SynchronousResult<Result>): Disposable;
}

export function requireReadable<T>(source: Readable<T>, operation: string): Readable<T> {
  if (typeof source?.get !== "function" || typeof source.subscribe !== "function")
    throw new TypeError(`${operation} expects a readable source`);
  return source;
}

export function disposerOf(subscription: Disposable): () => void {
  if (typeof subscription?.[disposeSymbol] !== "function")
    throw new TypeError("Readable.subscribe() must return a Disposable");
  return () => subscription[disposeSymbol]();
}

export function asyncDisposerOf(handle: AsyncDisposable, message: string): () => PromiseLike<void> {
  if (typeof handle?.[asyncDisposeSymbol] !== "function") throw new TypeError(message);
  return () => handle[asyncDisposeSymbol]();
}

export function assertListener(listener: unknown): asserts listener is () => void {
  if (typeof listener !== "function") {
    throw new TypeError("Signal subscriber must be a function");
  }
}
