import { computed, signal, type Readable } from './signals.js';

// Computed values only follow signals of this module. A bridge follows any other source until it is closed.
export function bridge<T>(source: Readable<T>): readonly [value: Readable<T>, close: () => void] {
  const [change, setChange] = signal({});
  const close = source.subscribe(() => setChange({}));
  const value = computed(() => {
    change.get();
    return source.get();
  });
  return [value, close];
}
