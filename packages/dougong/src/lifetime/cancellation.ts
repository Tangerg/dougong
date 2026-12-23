// Tells the end that someone asked for from a failure.
export function isCancellationReason(signal: AbortSignal, error: unknown): boolean {
  return (
    signal.aborted
    && (error === signal.reason || (error instanceof Error && error.name === 'AbortError'))
  );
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
  try {
    return await Promise.race([start(signal), aborted.promise]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}
