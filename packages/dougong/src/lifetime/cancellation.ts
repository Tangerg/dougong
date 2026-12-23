/**
 * Tells whether the error is the reason of this aborted signal, or an `AbortError`, which many APIs
 * throw in its place.
 */
export function isCancellationReason(signal: AbortSignal, error: unknown): boolean {
  if (!signal.aborted) return false;
  const name = (error as { readonly name?: unknown } | null | undefined)?.name;
  return error === signal.reason || name === 'AbortError';
}

/**
 * Returns the result of the work, or rejects with the reason of the signal once it aborts. The work
 * itself goes on unless it observes the signal.
 */
export async function waitForResult<T>(
  signal: AbortSignal,
  start: (signal: AbortSignal) => T,
): Promise<Awaited<T>> {
  signal.throwIfAborted();
  const aborted = Promise.withResolvers<never>();
  const abort = () => aborted.reject(signal.reason);
  signal.addEventListener('abort', abort, { once: true });
  try {
    return await Promise.race([aborted.promise, (async () => start(signal))()]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}
