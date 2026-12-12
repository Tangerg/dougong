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
  readonly releases: ReadonlySet<() => void>;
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

      const releases = new Set<() => void>();
      try {
        const entries = captureDataArray(current.source.get(), "Contribution source entries");
        const seen = new Map<string, Set<string>>();
        const offered = new Map<RetainedContribution<T>, () => void>();
        for (const candidate of entries) {
          const entry = captureContributionEntry(candidate);
          const keys = seen.get(entry.installation) ?? new Set<string>();
          if (keys.has(entry.key)) continue;
          keys.add(entry.key);
          seen.set(entry.installation, keys);
          const lease = current.source.retain(entry);
          if (lease === undefined) continue;
          const release = captureSynchronousDisposer(
            lease,
            "ContributionView.retain() must return a disposable lease",
          );
          // The lease is ours before its value getter can run application code.
          releases.add(release);
          offered.set(Object.freeze({ ...entry, value: lease.value }), release);
        }
        const selected: RetainedContribution<T>[] = [];
        const { select } = current;
        for (const contribution of select(Object.freeze([...offered.keys()]))) {
          if (!offered.delete(contribution))
            throw new TypeError(
              "Contribution selection must return distinct offered contributions",
            );
          selected.push(contribution);
        }
        for (const release of offered.values()) {
          releases.delete(release);
          release();
        }
        if (!binding)
          throw new DougongError(lifetimeDisposedCode, "Retained contributions are closed");
        if (binding !== current)
          throw new DougongError(
            contributionUnavailableCode,
            "Contribution source changed during selection",
          );

        current.selection = { values: Object.freeze(selected), releases };
        return current.selection.values;
      } catch (error) {
        current.selection = undefined;
        throw combineFailures(
          [error, ...releaseFailures(releases)],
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
