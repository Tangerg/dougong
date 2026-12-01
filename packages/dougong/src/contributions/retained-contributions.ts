import {
  contributionUnavailableCode,
  DougongError,
  lifetimeDisposedCode,
} from "../contracts/errors.js";
import { disposeSymbol, type Disposable } from "../contracts/resource.js";
import type { ContributionLease, ContributionView } from "./contribution-view.js";

export interface RetainedContributions<T> extends Disposable {
  get(): ReadonlyArray<T>;
}

// select orders the IDs to expose. A rejected candidate need only be borrowed
// during selection; retained IDs live until the next publication or disposal.
export function retainContributions<T>(
  source: ContributionView<T>,
  select: (values: ReadonlyMap<string, T>) => Iterable<string>,
  onChange: () => void,
): RetainedContributions<T> {
  let snapshot: ReadonlyArray<T> | undefined;
  let held: ContributionLease<T>[] = [];
  let closed = false;
  const release = () => {
    snapshot = undefined;
    const previous = held;
    held = [];
    for (const lease of previous) lease[disposeSymbol]();
  };
  const subscription = source.subscribe(() => {
    release();
    onChange();
  });
  return Object.freeze({
    get() {
      if (closed) throw new DougongError(lifetimeDisposedCode, "Retained contributions are closed");
      if (snapshot) return snapshot;
      const candidates = new Map<string, ContributionLease<T>>();
      try {
        for (const id of source.get()) {
          try {
            candidates.set(id, source.retain(id));
          } catch (error) {
            // Withdrawal may seal an entry before its removal has been published.
            if (!(error instanceof DougongError && error.code === contributionUnavailableCode))
              throw error;
          }
        }
        const values = new Map(Array.from(candidates, ([id, lease]) => [id, lease.value] as const));
        const selected: T[] = [];
        for (const id of select(values)) {
          const lease = candidates.get(id);
          if (!lease)
            throw new TypeError("Contribution selection must return distinct offered IDs");
          candidates.delete(id);
          held.push(lease);
          selected.push(lease.value);
        }
        snapshot = Object.freeze(selected);
        return snapshot;
      } catch (error) {
        release();
        throw error;
      } finally {
        for (const lease of candidates.values()) lease[disposeSymbol]();
      }
    },
    [disposeSymbol]() {
      if (closed) return;
      closed = true;
      subscription[disposeSymbol]();
      release();
    },
  });
}
