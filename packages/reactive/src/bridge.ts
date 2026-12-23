import { computed, signal, type Readable } from './signals.js';

/**
 * Lets computed values follow a source that does not come from this copy of the package. After
 * `close` the value stays what it was.
 */
export function bridge<T>(source: Readable<T>): readonly [value: Readable<T>, close: () => void] {
  const [change, setChange] = signal({});
  const close = source.subscribe(() => setChange({}));
  const value = computed(() => {
    change.get();
    return source.get();
  });
  keepUpToDate(value);
  return [value, close];
}

function keepUpToDate(value: Readable<unknown>) {
  value.subscribe(() => {});
}
