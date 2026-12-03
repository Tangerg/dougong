// Generated from shared/runtime-primitives/disposal-runtime.ts.
import { assertSynchronous } from "./async-result.js";

if (typeof Promise.withResolvers !== "function") {
  throw new Error("Unsupported JavaScript runtime: Promise.withResolvers is required");
}

export const disposeSymbol: typeof Symbol.dispose = (Symbol.dispose ??
  Symbol.for("Symbol.dispose")) as typeof Symbol.dispose;
export const asyncDisposeSymbol: typeof Symbol.asyncDispose = (Symbol.asyncDispose ??
  Symbol.for("Symbol.asyncDispose")) as typeof Symbol.asyncDispose;

export function captureSynchronousDisposer(resource: unknown, missing: string): () => void {
  const dispose = (resource as Partial<Disposable> | null)?.[disposeSymbol];
  if (typeof dispose !== "function") throw new TypeError(missing);
  return () =>
    assertSynchronous(Reflect.apply(dispose, resource, []), "Symbol.dispose must be synchronous");
}
