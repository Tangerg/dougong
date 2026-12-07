import { onAbort } from "./abort.js";
import { freezeAbortReason } from "./abort-reason.js";
import { onPromiseSettlement } from "./async-result.js";

// The caller owns the reason. External work receives only its own cancellation signal.
export function waitForResult<T>(
  signal: AbortSignal,
  start: (signal: AbortSignal) => T,
): Promise<Awaited<T>> {
  if (signal.aborted) return Promise.reject(signal.reason);
  const completion = Promise.withResolvers<Awaited<T>>();
  const controller = new AbortController();
  let waiting:
    | { completion: typeof completion; controller: AbortController; detach?: () => void }
    | undefined = { completion, controller };
  const finish = () => {
    const current = waiting;
    waiting = undefined;
    current?.detach?.();
    return current;
  };
  waiting.detach = onAbort(signal, (reason) => {
    const current = finish();
    if (!current) return;
    current.completion.reject(reason);
    current.controller.abort(freezeAbortReason());
  });
  const reject = (error: unknown) => finish()?.completion.reject(error);
  try {
    onPromiseSettlement(
      Promise.resolve(start(controller.signal)),
      (value) => finish()?.completion.resolve(value),
      reject,
    );
  } catch (error) {
    reject(error);
  }
  return completion.promise;
}
