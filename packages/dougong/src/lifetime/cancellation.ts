// Tells the end that someone asked for from a failure. Many APIs wrap the reason in an AbortError of
// their own, which can come from another realm and is therefore recognized by its name.
export function isCancellationReason(signal: AbortSignal, error: unknown): boolean {
  if (!signal.aborted) return false;
  const name = (error as { readonly name?: unknown } | null | undefined)?.name;
  return error === signal.reason || name === 'AbortError';
}

// Stops waiting when the signal aborts. The work itself only stops if it observes the signal.
export async function waitForResult<T>(
  signal: AbortSignal,
  start: (signal: AbortSignal) => T,
): Promise<Awaited<T>> {
  signal.throwIfAborted();
  const aborted = Promise.withResolvers<never>();
  const abort = () => aborted.reject(signal.reason);
  signal.addEventListener('abort', abort, { once: true });
  // Even if the work aborts the signal and fails at once, both rejections reach the race.
  const work = (async () => start(signal))();
  try {
    return await Promise.race([aborted.promise, work]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}
