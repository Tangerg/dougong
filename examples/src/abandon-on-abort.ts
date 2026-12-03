import { waitForResult } from "dougong/advanced";

// A generation can retire before the queued start gets its turn.
export async function abandonOnAbort<T>(signal: AbortSignal, start: () => PromiseLike<T>) {
  await Promise.resolve();
  return waitForResult(signal, start);
}
