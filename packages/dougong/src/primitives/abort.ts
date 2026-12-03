// Generated from shared/runtime-primitives/abort.ts.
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
  let registration:
    | {
        readonly source: AbortSignal;
        readonly observed: AbortSignal;
        readonly listener: () => void;
        readonly forward: () => void;
      }
    | undefined;
  const detach = () => {
    const current = registration;
    registration = undefined;
    if (!current) return;
    current.source.removeEventListener("abort", current.listener);
    current.observed.removeEventListener("abort", current.forward);
  };
  // The source owns the callback. The native dependent can outlive the source and must
  // reach it only weakly when another listener has stopped dispatch on the source.
  const observed = AbortSignal.any([signal]);
  const listener = notifyOnce(signal, callback, detach);
  const forward = forwardAbort(new WeakRef(listener));
  registration = { source: signal, observed, listener, forward };
  signal.addEventListener("abort", listener);
  observed.addEventListener("abort", forward);
  return detach;
}

function forwardAbort(listener: WeakRef<() => void>) {
  return () => listener.deref()?.();
}

// A separate scope keeps the signal and callback out of the context a retained detach shares.
function notifyOnce(
  signal: AbortSignal,
  callback: (reason: unknown) => unknown,
  detach: () => void,
) {
  return () => {
    if (!signal.aborted) return;
    detach();
    invokeAbortListener(callback, signal.reason);
  };
}

function invokeAbortListener(callback: (reason: unknown) => unknown, reason: unknown) {
  assertSynchronous(callback(reason), "Abort listeners must be synchronous");
}
