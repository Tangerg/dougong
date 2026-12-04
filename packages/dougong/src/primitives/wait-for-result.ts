import { onAbort } from "./abort.js";

// The caller owns the reason. External work receives only its own cancellation signal.
export function waitForResult<T>(
  signal: AbortSignal,
  start: (signal: AbortSignal) => T,
): Promise<Awaited<T>> {
  if (signal.aborted) return Promise.reject(signal.reason);
  const completion = Promise.withResolvers<Awaited<T>>();
  const controller = new AbortController();
  let waiting: { completion: typeof completion; controller: AbortController } | undefined = {
    completion,
    controller,
  };
  const detach = onAbort(signal, (reason) => {
    const current = waiting;
    if (!current) return;
    waiting = undefined;
    current.completion.reject(reason);
    current.controller.abort();
  });
  try {
    void Promise.resolve(start(controller.signal)).then(
      (value) => waiting?.completion.resolve(value),
      (error: unknown) => waiting?.completion.reject(error),
    );
  } catch (error) {
    waiting?.completion.reject(error);
  }
  return completion.promise.finally(() => {
    waiting = undefined;
    detach();
  });
}
