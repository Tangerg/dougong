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
  const dispose = subscription?.[disposeSymbol];
  if (typeof dispose !== "function")
    throw new TypeError("Readable.subscribe() must return a Disposable");
  return () => Reflect.apply(dispose, subscription, []);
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
