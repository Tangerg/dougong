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
import type { ContributionView } from "./contribution-view.js";

export interface RetainedContributions<T> extends Disposable {
  readonly get: () => ReadonlyArray<T>;
}

type ContributionSelection<T> = (values: ReadonlyMap<string, T>) => Iterable<string>;
type ContributionSelectionSource<T> = Pick<ContributionView<T>, "get" | "subscribe" | "retain">;

function captureSelectionSource<T>(source: ContributionSelectionSource<T>) {
  const readable = captureReadable(source, "retainContributions()");
  const retain = source.retain;
  if (typeof retain !== "function")
    throw new TypeError("Contribution source must implement retain");
  return { ...readable, retain: (id: string) => Reflect.apply(retain, source, [id]) };
}

interface RetainedSelection<T> {
  readonly values: ReadonlyArray<T>;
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

// select orders the IDs to expose. A rejected candidate need only be borrowed
// during selection; retained IDs live until the next publication or disposal.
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

      const releases = new Map<string, () => void>();
      const values = new Map<string, T>();
      try {
        const offered = captureDataArray(current.source.get(), "Contribution source IDs");
        for (const id of new Set(offered)) {
          const lease = current.source.retain(id);
          if (lease === undefined) continue;
          releases.set(
            id,
            captureSynchronousDisposer(
              lease,
              "ContributionView.retain() must return a disposable lease",
            ),
          );
          values.set(id, lease.value);
        }
        const selected = new Set<string>();
        const { select } = current;
        // A JavaScript selector can mutate its input Map. Publication uses the acquired values.
        for (const id of select(new Map(values))) {
          if (!releases.has(id) || selected.has(id))
            throw new TypeError("Contribution selection must return distinct offered IDs");
          selected.add(id);
        }
        for (const [id, release] of releases) {
          if (selected.has(id)) continue;
          releases.delete(id);
          release();
        }
        if (!binding)
          throw new DougongError(lifetimeDisposedCode, "Retained contributions are closed");
        if (binding !== current)
          throw new DougongError(
            contributionUnavailableCode,
            "Contribution source changed during selection",
          );

        const snapshot = Object.freeze(Array.from(selected, (id) => values.get(id)!));
        current.selection = {
          values: snapshot,
          releases: Array.from(selected, (id) => releases.get(id)!),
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
