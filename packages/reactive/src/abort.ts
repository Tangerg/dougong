// Generated from tooling/internal/abort.ts. Run pnpm generate:internal.
import { assertSynchronous, type SynchronousResult } from "./async-result.js";

// Runs the callback once on cancellation, at once if the signal has already aborted.
export function onAbort<Result>(
  signal: AbortSignal,
  callback: (reason: unknown) => SynchronousResult<Result>,
): () => void {
  if (typeof callback !== "function") throw new TypeError("Abort listener must be a function");
  if (signal.aborted) {
    invokeAbortListener(callback, signal.reason);
    return () => {};
  }
  let registration: { readonly signal: AbortSignal; readonly listener: () => void } | undefined;
  const detach = () => {
    const current = registration;
    registration = undefined;
    current?.signal.removeEventListener("abort", current.listener);
  };
  const listener = notifyOnce(signal, callback, detach);
  registration = { signal, listener };
  signal.addEventListener("abort", listener);
  return detach;
}

// A separate scope keeps the signal and callback out of the context a retained detach shares.
function notifyOnce(
  signal: AbortSignal,
  callback: (reason: unknown) => unknown,
  detach: () => void,
) {
  return () => {
    detach();
    invokeAbortListener(callback, signal.reason);
  };
}

function invokeAbortListener(callback: (reason: unknown) => unknown, reason: unknown) {
  assertSynchronous(callback(reason), "Abort listeners must be synchronous");
}
