import { computed, signal, type Readable } from './signals.js';

/**
 * Lets computed values follow a source that does not come from this copy of the package. The source
 * is read whenever it announces a change. After `close` it is not read again, and the value stays
 * what it was.
 */
export function bridge<T>(source: Readable<T>): readonly [value: Readable<T>, close: () => void] {
  let following = false;
  const unsubscribe = source.subscribe(() => {
    if (following) setResult(resultOf(source));
  });
  const [result, setResult] = signal(resultOf(source));
  following = true;
  const close = () => {
    following = false;
    unsubscribe();
  };
  return [computed(() => result.get()()), close];
}

function resultOf<T>(source: Readable<T>): () => T {
  try {
    const value = source.get();
    return () => value;
  } catch (error) {
    return () => {
      throw error;
    };
  }
}
