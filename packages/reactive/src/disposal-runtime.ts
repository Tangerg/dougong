// Generated from shared/runtime-primitives/disposal-runtime.ts.
import { assertSynchronous, observeCompletion } from "./async-result.js";

if (typeof Promise.withResolvers !== "function") {
  throw new Error("Unsupported JavaScript runtime: Promise.withResolvers is required");
}

if (typeof Symbol.dispose !== "symbol" || typeof Symbol.asyncDispose !== "symbol") {
  throw new Error(
    "Unsupported JavaScript runtime: Symbol.dispose and Symbol.asyncDispose are required",
  );
}

// The caller already requested this registration. Reject the protocol violation now,
// but release any handle that arrives later. A failed late release surfaces independently.
export function rejectRegistration(
  result: unknown,
  protocol: typeof Symbol.dispose | typeof Symbol.asyncDispose,
  message: string,
): never {
  observeCompletion(
    result,
    (handle) => {
      const release = (handle as Partial<Disposable & AsyncDisposable> | null)?.[protocol];
      if (typeof release !== "function") return;
      if (protocol === Symbol.dispose) return bindSynchronousDisposer(handle, release)();
      return Reflect.apply(release, handle, []);
    },
    () => undefined,
  );
  throw new TypeError(message);
}

export function bindSynchronousDisposer(resource: unknown, dispose: () => void) {
  return () =>
    assertSynchronous(Reflect.apply(dispose, resource, []), "Symbol.dispose must be synchronous");
}

export function captureSynchronousDisposer(handle: unknown, missing: string): () => void {
  const dispose = (handle as Partial<Disposable> | null)?.[Symbol.dispose];
  if (typeof dispose !== "function") rejectRegistration(handle, Symbol.dispose, missing);
  return bindSynchronousDisposer(handle, dispose);
}
