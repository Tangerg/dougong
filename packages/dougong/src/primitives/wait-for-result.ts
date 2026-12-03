import { onAbort } from "./abort.js";

// The operation owns its eventual outcome. A pending result must release the caller on cancellation.
export function waitForResult<T>(signal: AbortSignal, start: () => T): Promise<Awaited<T>> {
  if (signal.aborted) return Promise.reject(signal.reason);
  let waiting: PromiseWithResolvers<Awaited<T>> | undefined = Promise.withResolvers<Awaited<T>>();
  const { promise } = waiting;
  const detach = onAbort(AbortSignal.any([signal]), (reason) => {
    waiting?.reject(reason);
    waiting = undefined;
  });
  try {
    void Promise.resolve(start()).then(
      (value) => waiting?.resolve(value),
      (error: unknown) => waiting?.reject(error),
    );
  } catch (error) {
    waiting?.reject(error);
  }
  return promise.finally(() => {
    waiting = undefined;
    detach();
  });
}
