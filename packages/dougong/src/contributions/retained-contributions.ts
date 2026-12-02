import {
  contributionUnavailableCode,
  DougongError,
  lifetimeDisposedCode,
} from "../contracts/errors.js";
import { disposeSymbol, type Disposable } from "../contracts/resource.js";
import type { SynchronousResult } from "../primitives/async-result.js";
import type { ContributionLease, ContributionView } from "./contribution-view.js";

export interface RetainedContributions<T> extends Disposable {
  readonly get: () => ReadonlyArray<T>;
}

type ContributionSelection<T> = (values: ReadonlyMap<string, T>) => Iterable<string>;

// select orders the IDs to expose. A rejected candidate need only be borrowed
// during selection; retained IDs live until the next publication or disposal.
// onChange is the source's snapshot subscriber, so the source checks and reports its result.
export function retainContributions<T, Result>(
  source: ContributionView<T>,
  select: ContributionSelection<T>,
  onChange: () => SynchronousResult<Result>,
): RetainedContributions<T> {
  // Disposal drops the binding, so a retained handle keeps neither the source nor the selection alive.
  let binding:
    | { readonly source: ContributionView<T>; readonly select: ContributionSelection<T> }
    | undefined = { source, select };
  let snapshot: ReadonlyArray<T> | undefined;
  let held: ContributionLease<T>[] = [];
  const release = () => {
    snapshot = undefined;
    const previous = held;
    held = [];
    for (const lease of previous) lease[disposeSymbol]();
  };
  const subscription = source.subscribe(() => {
    release();
    return onChange();
  });
  return Object.freeze({
    get() {
      if (!binding)
        throw new DougongError(lifetimeDisposedCode, "Retained contributions are closed");
      if (snapshot) return snapshot;
      const candidates = new Map<string, ContributionLease<T>>();
      try {
        for (const id of binding.source.get()) {
          try {
            candidates.set(id, binding.source.retain(id));
          } catch (error) {
            // Withdrawal may seal an entry before its removal has been published.
            if (!(error instanceof DougongError && error.code === contributionUnavailableCode))
              throw error;
          }
        }
        const values = new Map(Array.from(candidates, ([id, lease]) => [id, lease.value] as const));
        const selected: T[] = [];
        for (const id of binding.select(values)) {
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
      if (!binding) return;
      binding = undefined;
      subscription[disposeSymbol]();
      release();
    },
  });
}
