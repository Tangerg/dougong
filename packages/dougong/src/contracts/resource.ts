export type Awaitable<T> = T | PromiseLike<T>;

export { asyncDisposeSymbol, disposeSymbol } from "../primitives/disposal-runtime.js";

export interface Disposable {
  [Symbol.dispose](): void;
}

export interface AsyncDisposable {
  [Symbol.asyncDispose](): PromiseLike<void>;
}

export type Resource = Disposable | AsyncDisposable;

export interface Publication extends Disposable {
  readonly handle: object;
  publish(): void;
}
