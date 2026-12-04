// Generated from shared/runtime-primitives/readable.ts.
import type { SynchronousResult } from "./async-result.js";
import { captureSynchronousDisposer } from "./disposal-runtime.js";

export interface Readable<T> {
  get(): T;
  subscribe<Result>(listener: () => SynchronousResult<Result>): Disposable;
}

export interface CapturedReadable<T> {
  get(): T;
  subscribe<Result>(listener: () => SynchronousResult<Result>): () => void;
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
