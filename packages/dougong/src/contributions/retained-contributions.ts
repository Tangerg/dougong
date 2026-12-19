import {
  contributionUnavailableCode,
  DougongError,
  lifetimeDisposedCode,
} from "../errors/dougong-error.js";
import {
  batchSnapshotNotifications,
  invokeSnapshotSubscriber,
} from "../observation/snapshot-view.js";
import { captureSynchronousDisposer } from "../primitives/disposal-runtime.js";
import { synchronousValues } from "../primitives/synchronous-iteration.js";
import { rejectInvalidResult, type SynchronousResult } from "../primitives/async-result.js";
import { combineFailures } from "../primitives/failures.js";
import { captureReadable } from "../primitives/readable.js";
import { copyDenseArray } from "../primitives/data-capture.js";
import { assertContributionEntry, type ContributionEntry } from "./contribution-entry.js";
import type {
  ContributionLease,
  ContributionView,
  RetainedContribution,
} from "./contribution-view.js";

export interface RetainedContributions<T> extends Disposable {
  readonly get: () => ReadonlyArray<RetainedContribution<T>>;
}

type ContributionSelection<T> = (
  contributions: ReadonlyArray<RetainedContribution<T>>,
) => Iterable<RetainedContribution<T>>;
type ContributionSelectionSource<T> = Pick<ContributionView<T>, "get" | "subscribe" | "retain">;

function captureSelectionSource<T>(source: ContributionSelectionSource<T>) {
  const { get, subscribe } = captureReadable(source, "retainContributions()");
  const retain = source.retain;
  if (typeof retain !== "function")
    throw new TypeError("Contribution source must implement retain");
  return {
    subscribe,
    get(): readonly ContributionEntry[] {
      const snapshot = get();
      if (!Array.isArray(snapshot))
        rejectInvalidResult(snapshot, "Contribution source entries must be an array");
      return snapshot;
    },
    retain: (entry: ContributionEntry) => Reflect.apply(retain, source, [entry]),
  };
}

// A reader may keep an old row. It can keep the identity, but must not keep the
// payload or the disposer once this selection returns the lease.
interface BorrowedValue<T> {
  value?: T;
}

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

class RetainedSelection<T> {
  readonly #leases = new Map<
    RetainedContribution<T>,
    { borrowed: BorrowedValue<T>; release: () => void }
  >();
  values?: ReadonlyArray<RetainedContribution<T>>;

  read<Result>(current: () => SelectionBinding<T, Result>) {
    const snapshot = current().source.get();
    const entries = copyDenseArray(snapshot, "Contribution source entries");
    // Host diagnostics can trigger a publication. Expose the complete set of borrows.
    batchSnapshotNotifications(() => {
      for (const entry of entries) {
        assertContributionEntry(entry);
        const lease = current().source.retain(entry);
        if (lease !== undefined) this.#add(entry, lease);
      }
    });

    const { select } = current();
    const selected = synchronousValues(
      select(Object.freeze([...this.#leases.keys()])),
      "Contribution selection must be synchronous",
    );
    const kept = new Set<RetainedContribution<T>>();
    for (const row of selected) {
      current();
      if (!this.#leases.has(row) || kept.has(row))
        throw new TypeError("Contribution selection must return distinct offered contributions");
      kept.add(row);
    }
    if (kept.size !== this.#leases.size) this.#release(kept);
    // A batched source can already have a newer snapshot before our subscriber runs.
    const latest = current().source.get();
    current();
    if (latest !== snapshot) throw supersededSelection();
    return (this.values = Object.freeze([...kept]));
  }

  #add(entry: ContributionEntry, lease: ContributionLease<T>) {
    const release = captureSynchronousDisposer(
      lease,
      "ContributionView.retain() must return a disposable lease",
    );
    // Own the lease before either getter can run application code.
    const borrowed: BorrowedValue<T> = Object.create(null);
    this.#leases.set(projectContribution(entry, borrowed), { borrowed, release });
    if (lease.entry !== entry) throw supersededSelection();
    borrowed.value = lease.value;
  }

  close(unsubscribe?: () => void) {
    this.#release(undefined, unsubscribe);
  }

  releaseAfterFailure(error: unknown) {
    return combineFailures(
      [error, ...this.#returnLeases()],
      "Contribution selection and release failed",
    );
  }

  #release(kept?: ReadonlySet<RetainedContribution<T>>, unsubscribe?: () => void) {
    const errors = this.#returnLeases(kept, unsubscribe);
    if (errors.length) throw combineFailures(errors, "Contribution release failed");
  }

  #returnLeases(kept?: ReadonlySet<RetainedContribution<T>>, unsubscribe?: () => void) {
    // Revoke every returning row first. A reentrant close takes over the remaining leases.
    for (const [row, { borrowed }] of this.#leases) {
      if (!kept?.has(row)) delete borrowed.value;
    }
    const errors: unknown[] = [];
    const release = (dispose: () => void) => {
      try {
        dispose();
      } catch (error) {
        errors.push(error);
      }
    };
    batchSnapshotNotifications(() => {
      if (unsubscribe) release(unsubscribe);
      for (const [row, lease] of this.#leases) {
        if (kept?.has(row)) continue;
        this.#leases.delete(row);
        release(lease.release);
      }
    });
    return errors;
  }
}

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
  selection: RetainedSelection<T> | undefined;
}

// The selector chooses both membership and order. Only selected leases survive selection.
export function retainContributions<T, Result>(
  source: ContributionSelectionSource<T>,
  select: ContributionSelection<T>,
  onChange: () => SynchronousResult<Result>,
): RetainedContributions<T> {
  if (typeof select !== "function") throw new TypeError("Contribution selector must be a function");
  if (typeof onChange !== "function")
    throw new TypeError("Contribution change listener must be a function");
  const captured = captureSelectionSource(source);
  let binding: SelectionBinding<T, Result> | undefined = {
    source: captured,
    select,
    onChange,
    selection: undefined,
  };
  let releaseDepth = 0;
  try {
    binding.unsubscribe = captured.subscribe(() => {
      if (!binding) return;
      const previous = binding.selection;
      binding.selection = undefined;
      // A lease can publish again or close the reader while other leases are still held.
      releaseDepth++;
      try {
        previous?.close();
      } finally {
        releaseDepth--;
      }
      if (releaseDepth || !binding) return;
      invokeSnapshotSubscriber(binding.onChange);
    });
  } catch (error) {
    binding = undefined;
    throw error;
  }

  function requireOpen() {
    if (!binding) throw new DougongError(lifetimeDisposedCode, "Retained contributions are closed");
    return binding;
  }

  return Object.freeze({
    get() {
      const current = requireOpen();
      if (current.selection?.values) return current.selection.values;
      if (current.selection)
        throw new TypeError("Cannot read retained contributions while selecting");

      // A selector can publish or close the reader. Its leases belong to the reader
      // from the first borrow, even before a selection has been returned.
      const selection = new RetainedSelection<T>();
      current.selection = selection;
      try {
        return selection.read(() => {
          if (requireOpen().selection !== selection) throw supersededSelection();
          return current;
        });
      } catch (error) {
        try {
          throw selection.releaseAfterFailure(error);
        } finally {
          if (current.selection === selection) current.selection = undefined;
        }
      }
    },
    [Symbol.dispose]() {
      const current = binding;
      if (!current) return;
      binding = undefined;
      if (current.selection) current.selection.close(current.unsubscribe);
      else current.unsubscribe?.();
    },
  });
}
