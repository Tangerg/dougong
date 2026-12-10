import {
  contributionUnavailableCode,
  DougongError,
  lifetimeDisposedCode,
} from "../errors/dougong-error.js";
import { captureSynchronousDisposer, disposeSymbol } from "../primitives/disposal-runtime.js";
import type { SynchronousResult } from "../primitives/async-result.js";
import { combineFailures } from "../primitives/failures.js";
import { captureReadable } from "../primitives/readable.js";
import { captureDataArray } from "../primitives/data-array.js";
import { captureContributionEntry, type ContributionEntry } from "./contribution-entry.js";
import type { ContributionView } from "./contribution-view.js";

export interface RetainedContribution<T> extends ContributionEntry {
  readonly value: T;
}

export interface RetainedContributions<T> extends Disposable {
  readonly get: () => ReadonlyArray<RetainedContribution<T>>;
}

type ContributionSelection<T> = (
  contributions: ReadonlyArray<RetainedContribution<T>>,
) => Iterable<RetainedContribution<T>>;
type ContributionSelectionSource<T> = Pick<ContributionView<T>, "get" | "subscribe" | "retain">;

function captureSelectionSource<T>(source: ContributionSelectionSource<T>) {
  const readable = captureReadable(source, "retainContributions()");
  const retain = source.retain;
  if (typeof retain !== "function")
    throw new TypeError("Contribution source must implement retain");
  return {
    ...readable,
    retain: (entry: ContributionEntry) => Reflect.apply(retain, source, [entry]),
  };
}

interface RetainedSelection<T> {
  readonly values: ReadonlyArray<RetainedContribution<T>>;
  readonly releases: ReadonlyArray<() => void>;
}

type SelectionState<T> = RetainedSelection<T> | "selecting" | undefined;

interface SelectionBinding<T, Result> {
  readonly source: ReturnType<typeof captureSelectionSource<T>>;
  readonly select: ContributionSelection<T>;
  readonly onChange: () => SynchronousResult<Result>;
  unsubscribe?: () => void;
  selection: SelectionState<T>;
}

// select orders the contributions to expose. A rejected candidate need only be
// borrowed during selection; retained ones live until the next publication or disposal.
// onChange is the source's snapshot subscriber, so the source checks and reports its result.
export function retainContributions<T, Result>(
  source: ContributionSelectionSource<T>,
  select: ContributionSelection<T>,
  onChange: () => SynchronousResult<Result>,
): RetainedContributions<T> {
  // A publication replaces the binding before calling observers, so an older read cannot publish.
  const captured = captureSelectionSource(source);
  let binding: SelectionBinding<T, Result> | undefined = {
    source: captured,
    select,
    onChange,
    selection: undefined,
  };
  let releaseDepth = 0;
  try {
    const unsubscribe = captured.subscribe<Result | undefined>(() => {
      const previous = binding;
      if (!previous) return;
      binding = { ...previous, selection: undefined };
      // A lease can publish again or close the reader while other leases are still held.
      releaseDepth++;
      try {
        releaseSelection(previous.selection);
      } finally {
        releaseDepth--;
      }
      if (releaseDepth) return;
      const notify = binding?.onChange;
      return notify?.();
    });
    // Both subscribing and obtaining the disposer can synchronously replace the binding.
    binding.unsubscribe = unsubscribe;
  } catch (error) {
    binding = undefined;
    throw error;
  }

  return Object.freeze({
    get() {
      const current = binding;
      if (!current)
        throw new DougongError(lifetimeDisposedCode, "Retained contributions are closed");
      if (current.selection === "selecting")
        throw new TypeError("Cannot read retained contributions while selecting");
      if (current.selection) return current.selection.values;
      current.selection = "selecting";

      const releases = new Map<RetainedContribution<T>, () => void>();
      try {
        const offered = captureDataArray(current.source.get(), "Contribution source entries");
        const seen = new Set<string>();
        for (const candidate of offered) {
          const { entry, id } = captureContributionEntry(candidate);
          if (seen.has(id)) continue;
          seen.add(id);
          const lease = current.source.retain(entry);
          if (lease === undefined) continue;
          const release = captureSynchronousDisposer(
            lease,
            "ContributionView.retain() must return a disposable lease",
          );
          releases.set(Object.freeze({ ...entry, value: lease.value }), release);
        }
        const selected = new Set<RetainedContribution<T>>();
        const { select } = current;
        for (const contribution of select(Object.freeze([...releases.keys()]))) {
          if (!releases.has(contribution) || selected.has(contribution))
            throw new TypeError(
              "Contribution selection must return distinct offered contributions",
            );
          selected.add(contribution);
        }
        for (const [contribution, release] of releases) {
          if (selected.has(contribution)) continue;
          releases.delete(contribution);
          release();
        }
        if (!binding)
          throw new DougongError(lifetimeDisposedCode, "Retained contributions are closed");
        if (binding !== current)
          throw new DougongError(
            contributionUnavailableCode,
            "Contribution source changed during selection",
          );

        const snapshot = Object.freeze([...selected]);
        current.selection = {
          values: snapshot,
          releases: Array.from(selected, (contribution) => releases.get(contribution)!),
        };
        return snapshot;
      } catch (error) {
        current.selection = undefined;
        throw combineFailures(
          [error, ...releaseFailures(releases.values())],
          "Contribution selection and release failed",
        );
      }
    },
    [disposeSymbol]() {
      const current = binding;
      if (!current) return;
      binding = undefined;
      releaseSelection(current.selection, current.unsubscribe);
    },
  });
}

function releaseSelection<T>(selection: SelectionState<T>, unsubscribe?: () => void) {
  const releases = selection && selection !== "selecting" ? selection.releases : [];
  const errors = releaseFailures(unsubscribe ? [unsubscribe, ...releases] : releases);
  if (errors.length) throw combineFailures(errors, "Contribution release failed");
}

function releaseFailures(releases: Iterable<() => void>): unknown[] {
  const errors: unknown[] = [];
  for (const release of releases) {
    try {
      release();
    } catch (error) {
      errors.push(error);
    }
  }
  return errors;
}
