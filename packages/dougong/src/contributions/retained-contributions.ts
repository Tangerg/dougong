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

interface RetainedSelection<T> {
  readonly values: ReadonlyArray<T>;
  readonly leases: ReadonlyArray<ContributionLease<T>>;
}

interface SelectionBinding<T> {
  readonly source: ContributionView<T>;
  readonly select: ContributionSelection<T>;
  selection: RetainedSelection<T> | "selecting" | undefined;
}

// select orders the IDs to expose. A rejected candidate need only be borrowed
// during selection; retained IDs live until the next publication or disposal.
// onChange is the source's snapshot subscriber, so the source checks and reports its result.
export function retainContributions<T, Result>(
  source: ContributionView<T>,
  select: ContributionSelection<T>,
  onChange: () => SynchronousResult<Result>,
): RetainedContributions<T> {
  // A publication replaces the binding before calling observers, so an older read cannot publish.
  let binding: SelectionBinding<T> | undefined = { source, select, selection: undefined };
  const subscription = source.subscribe<Result | undefined>(() => {
    const previous = binding;
    if (!previous) return;
    binding = { source: previous.source, select: previous.select, selection: undefined };
    releaseSelection(previous.selection);
    return onChange();
  });

  return Object.freeze({
    get() {
      const current = binding;
      if (!current)
        throw new DougongError(lifetimeDisposedCode, "Retained contributions are closed");
      if (current.selection === "selecting")
        throw new TypeError("Cannot read retained contributions while selecting");
      if (current.selection) return current.selection.values;
      current.selection = "selecting";

      const candidates = new Map<string, ContributionLease<T>>();
      try {
        for (const id of current.source.get()) {
          try {
            candidates.set(id, current.source.retain(id));
          } catch (error) {
            // Withdrawal may seal an entry before its removal has been published.
            if (!(error instanceof DougongError && error.code === contributionUnavailableCode))
              throw error;
          }
        }
        const values = new Map(Array.from(candidates, ([id, lease]) => [id, lease.value] as const));
        const selected = new Set<string>();
        for (const id of current.select(values)) {
          if (!candidates.has(id) || selected.has(id))
            throw new TypeError("Contribution selection must return distinct offered IDs");
          selected.add(id);
        }
        for (const [id, lease] of candidates) {
          if (selected.has(id)) continue;
          candidates.delete(id);
          lease[disposeSymbol]();
        }
        if (!binding)
          throw new DougongError(lifetimeDisposedCode, "Retained contributions are closed");
        if (binding !== current)
          throw new DougongError(
            contributionUnavailableCode,
            "Contribution source changed during selection",
          );

        const leases = [...selected].map((id) => candidates.get(id)!);
        const snapshot = Object.freeze(leases.map((lease) => lease.value));
        current.selection = { values: snapshot, leases };
        candidates.clear();
        return snapshot;
      } finally {
        if (current.selection === "selecting") current.selection = undefined;
        for (const lease of candidates.values()) lease[disposeSymbol]();
      }
    },
    [disposeSymbol]() {
      const current = binding;
      if (!current) return;
      binding = undefined;
      try {
        subscription[disposeSymbol]();
      } finally {
        releaseSelection(current.selection);
      }
    },
  });
}

function releaseSelection<T>(selection: SelectionBinding<T>["selection"]) {
  if (selection && selection !== "selecting")
    for (const lease of selection.leases) lease[disposeSymbol]();
}
