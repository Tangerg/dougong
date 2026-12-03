import {
  contributionUnavailableCode,
  DougongError,
  lifetimeDisposedCode,
} from "../errors/dougong-error.js";
import { disposeSymbol } from "../lifetime/resource.js";
import { assertSynchronous, type SynchronousResult } from "../primitives/async-result.js";
import { combineFailures } from "../primitives/failures.js";
import type { ContributionLease, ContributionView } from "./contribution-view.js";

export interface RetainedContributions<T> extends Disposable {
  readonly get: () => ReadonlyArray<T>;
}

type ContributionSelection<T> = (values: ReadonlyMap<string, T>) => Iterable<string>;

interface RetainedSelection<T> {
  readonly values: ReadonlyArray<T>;
  readonly leases: ReadonlyArray<ContributionLease<T>>;
}

type SelectionState<T> = RetainedSelection<T> | "selecting" | undefined;

interface SelectionBinding<T, Result> {
  readonly source: ContributionView<T>;
  readonly select: ContributionSelection<T>;
  readonly onChange: () => SynchronousResult<Result>;
  subscription?: Disposable;
  selection: SelectionState<T>;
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
  let binding: SelectionBinding<T, Result> | undefined = {
    source,
    select,
    onChange,
    selection: undefined,
  };
  const subscription = source.subscribe<Result | undefined>(() => {
    const previous = binding;
    if (!previous) return;
    binding = { ...previous, selection: undefined };
    releaseSelection(previous.selection);
    const { onChange: notify } = previous;
    return notify();
  });
  // A source may publish during subscribe. The returned subscription belongs to the latest binding.
  binding.subscription = subscription;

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
        const { select } = current;
        for (const id of select(values)) {
          if (!candidates.has(id) || selected.has(id))
            throw new TypeError("Contribution selection must return distinct offered IDs");
          selected.add(id);
        }
        for (const [id, lease] of candidates) {
          if (selected.has(id)) continue;
          candidates.delete(id);
          releaseContributionResource(lease);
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
        return snapshot;
      } catch (error) {
        current.selection = undefined;
        throw combineFailures(
          [error, ...releaseFailures(candidates.values())],
          "Contribution selection and release failed",
        );
      }
    },
    [disposeSymbol]() {
      const current = binding;
      if (!current) return;
      binding = undefined;
      releaseSelection(current.selection, current.subscription);
    },
  });
}

function releaseSelection<T>(selection: SelectionState<T>, subscription?: Disposable) {
  const leases = selection && selection !== "selecting" ? selection.leases : [];
  const errors = releaseFailures(subscription ? [subscription, ...leases] : leases);
  if (errors.length) throw combineFailures(errors, "Contribution release failed");
}

function releaseFailures(resources: Iterable<Disposable>): unknown[] {
  const errors: unknown[] = [];
  for (const resource of resources) {
    try {
      releaseContributionResource(resource);
    } catch (error) {
      errors.push(error);
    }
  }
  return errors;
}

function releaseContributionResource(resource: Disposable) {
  assertSynchronous(resource[disposeSymbol](), "Contribution release must be synchronous");
}
