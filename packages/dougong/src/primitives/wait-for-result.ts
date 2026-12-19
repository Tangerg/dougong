import { disposeSymbol } from "./disposal-runtime.js";
import {
  createCancellation,
  requireCancellationSignal,
  type CancellationSignal,
  type CancellationSource,
} from "./cancellation.js";
import { onPromiseSettlement } from "./async-result.js";

// The caller owns the reason. External work receives only its own cancellation signal.
export function waitForResult<T>(
  signal: CancellationSignal,
  start: (signal: CancellationSignal) => T,
): Promise<Awaited<T>> {
  if (requireCancellationSignal(signal).aborted) return Promise.reject(signal.reason);
  const completion = Promise.withResolvers<Awaited<T>>();
  const controller = createCancellation();
  let waiting:
    | { completion: typeof completion; controller: CancellationSource; subscription?: Disposable }
    | undefined = { completion, controller };
  const finish = () => {
    const current = waiting;
    waiting = undefined;
    current?.subscription?.[disposeSymbol]();
    return current;
  };
  waiting.subscription = signal.onAbort((reason) => {
    const current = finish();
    if (!current) return;
    current.completion.reject(reason);
    current.controller.abort();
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
