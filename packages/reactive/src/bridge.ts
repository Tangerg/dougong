import { computed, signal, type Readable } from './signals.js';

// Computed values only follow signals of this module. A bridge follows any other source until it is closed.
export function bridge<T>(source: Readable<T>): readonly [value: Readable<T>, close: () => void] {
  const [change, setChange] = signal({});
  const close = source.subscribe(() => setChange({}));
  const value = computed(() => {
    change.get();
    return source.get();
  });
  // From the start, even if nobody else listens. If it were only calculated when it is read, it would
  // show one listener what another has just changed, before the others see it.
  value.subscribe(() => {});
  return [value, close];
}
