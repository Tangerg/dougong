export type Awaitable<T> = T | PromiseLike<T>;

export { asyncDisposeSymbol, disposeSymbol } from "../primitives/disposal-runtime.js";

export type Resource = Disposable | AsyncDisposable;

export interface Publication extends Disposable {
  readonly handle: object;
  publish(): void;
}
