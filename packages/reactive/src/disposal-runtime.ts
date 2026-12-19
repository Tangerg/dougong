// Generated from shared/runtime-primitives/disposal-runtime.ts.
import { assertSynchronous } from "./async-result.js";

if (typeof Promise.withResolvers !== "function") {
  throw new Error("Unsupported JavaScript runtime: Promise.withResolvers is required");
}

if (typeof Symbol.dispose !== "symbol" || typeof Symbol.asyncDispose !== "symbol") {
  throw new Error(
    "Unsupported JavaScript runtime: Symbol.dispose and Symbol.asyncDispose are required",
  );
}

export function captureSynchronousDisposer(resource: unknown, missing: string): () => void {
  const dispose = (resource as Partial<Disposable> | null)?.[Symbol.dispose];
  if (typeof dispose !== "function") throw new TypeError(missing);
  return () =>
    assertSynchronous(Reflect.apply(dispose, resource, []), "Symbol.dispose must be synchronous");
}
