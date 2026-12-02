import { asyncDisposeSymbol, disposeSymbol } from "../primitives/disposal-runtime.js";
import { assertSynchronous } from "../primitives/async-result.js";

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

const invalidResourceMessage = "Resource must implement Symbol.dispose or Symbol.asyncDispose";

// A control handle ends its own operation; adopting it would make shutdown wait on itself.
const controlHandles = new WeakSet<object>();
// An external resource has one Lifetime owner until its release succeeds.
const claimedResources = new WeakSet<object>();

export function markControlHandle<Handle extends object>(handle: Handle): Handle {
  controlHandles.add(handle);
  return handle;
}

export function claimResource(resource: Resource): () => void {
  if (controlHandles.has(resource))
    throw new TypeError("Owned control handles cannot be adopted as resources");
  if (claimedResources.has(resource)) throw new TypeError("Resource already has a Lifetime owner");
  claimedResources.add(resource);
  return () => {
    claimedResources.delete(resource);
  };
}

export function captureDisposer(resource: Resource): () => Awaitable<void> {
  if ((typeof resource !== "object" && typeof resource !== "function") || resource === null)
    throw new TypeError(invalidResourceMessage);
  const asynchronous = (resource as Partial<AsyncDisposable>)[asyncDisposeSymbol];
  if (asynchronous !== undefined && asynchronous !== null) {
    if (typeof asynchronous !== "function")
      throw new TypeError("Symbol.asyncDispose must be a function");
    return () => asynchronous.call(resource);
  }
  const synchronous = (resource as Partial<Disposable>)[disposeSymbol];
  if (typeof synchronous !== "function") throw new TypeError(invalidResourceMessage);
  return () => assertSynchronous(synchronous.call(resource), "Symbol.dispose must be synchronous");
}
