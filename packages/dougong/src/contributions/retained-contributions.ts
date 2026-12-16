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
import type { ContributionView, RetainedContribution } from "./contribution-view.js";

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

// A reader may keep an old row. It can keep the identity, but must not keep the
// payload or the disposer once this selection returns the lease.
interface BorrowedValue<T> {
  value?: T;
}

type SelectionLeases<T> = Map<() => void, BorrowedValue<T>>;

function projectContribution<T>(
  entry: ContributionEntry,
  borrowed: BorrowedValue<T>,
): RetainedContribution<T> {
  return Object.freeze({
    entry,
    get value() {
      if (!("value" in borrowed))
        throw new DougongError(lifetimeDisposedCode, "Contribution lease has been released");
      return borrowed.value;
    },
  });
}

interface RetainedSelection<T> {
  readonly values: ReadonlyArray<RetainedContribution<T>>;
  readonly leases: SelectionLeases<T>;
}

type SelectionState<T> = RetainedSelection<T> | "selecting" | undefined;

function supersededSelection() {
  return new DougongError(
    contributionUnavailableCode,
    "Contribution source changed during selection",
  );
}

interface SelectionBinding<T, Result> {
  readonly source: ReturnType<typeof captureSelectionSource<T>>;
  readonly select: ContributionSelection<T>;
  readonly onChange: () => SynchronousResult<Result>;
  unsubscribe?: () => void;
  selection: SelectionState<T>;
}

// The selector chooses both membership and order. Only selected leases survive selection.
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

      const leases: SelectionLeases<T> = new Map();
      try {
        const snapshot = current.source.get();
        const entries = captureDataArray(snapshot, "Contribution source entries");
        const offered = new Map<RetainedContribution<T>, () => void>();
        for (const candidate of entries) {
          const entry = captureContributionEntry(candidate);
          const lease = current.source.retain(entry);
          if (lease === undefined) continue;
          const release = captureSynchronousDisposer(
            lease,
            "ContributionView.retain() must return a disposable lease",
          );
          // The lease is ours before either getter can run application code.
          const borrowed: BorrowedValue<T> = Object.create(null);
          leases.set(release, borrowed);
          if (lease.entry !== candidate) throw supersededSelection();
          borrowed.value = lease.value;
          offered.set(projectContribution(candidate, borrowed), release);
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
        releaseAll(revoke(leases, offered.values()));
        // Delivery can be batched. A newer snapshot can already exist before our subscriber runs.
        const latest = binding === current ? current.source.get() : undefined;
        if (!binding)
          throw new DougongError(lifetimeDisposedCode, "Retained contributions are closed");
        if (binding !== current || latest !== snapshot) throw supersededSelection();

        current.selection = { values: Object.freeze(selected), leases };
        return current.selection.values;
      } catch (error) {
        current.selection = undefined;
        throw combineFailures(
          [error, ...releaseFailures(revoke(leases))],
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
  const releases = selection && selection !== "selecting" ? revoke(selection.leases) : [];
  if (unsubscribe) releases.unshift(unsubscribe);
  releaseAll(releases);
}

function revoke<T>(leases: SelectionLeases<T>, releases: Iterable<() => void> = leases.keys()) {
  // Every returning lease must be unreadable before any disposer can reenter.
  const pending = [...releases];
  for (const release of pending) {
    delete leases.get(release)!.value;
    leases.delete(release);
  }
  return pending;
}

function releaseAll(releases: ReadonlyArray<() => void>) {
  const errors = releaseFailures(releases);
  if (errors.length) throw combineFailures(errors, "Contribution release failed");
}

function releaseFailures(releases: ReadonlyArray<() => void>): unknown[] {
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
