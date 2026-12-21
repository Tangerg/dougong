import {
  DougongError,
  lifetimeDisposedCode,
  contributionUnavailableCode,
} from '../errors/dougong-error.js';
import type { Lifetime } from '../lifetime/lifetime.js';
import type { Awaitable } from '../lifetime/resource.js';
import type { SnapshotView } from '../observation/snapshot-view.js';
import {
  captureContributionAddress,
  describeContribution,
  type ContributionEntry,
} from './contribution-entry.js';

export interface RetainedContribution<T> {
  /** The exact publication borrowed. It remains comparable after release. */
  readonly entry: ContributionEntry;
  /** Readable only until release. */
  readonly value: T;
}

// A lease keeps its owner busy until disposal. Cancellation can still reach the owner.
export interface ContributionLease<T> extends RetainedContribution<T>, Disposable {}

export interface ContributionView<T> extends SnapshotView<ReadonlyArray<ContributionEntry>> {
  readonly use: <Result>(
    entry: ContributionEntry,
    callback: (value: T) => Awaitable<Result>,
  ) => Promise<Awaited<Result>>;
  readonly retain: (entry: ContributionEntry) => ContributionLease<T> | undefined;
}

interface ContributionSource {
  snapshot(id: string): readonly ContributionEntry[] | undefined;
  subscribe(id: string, listener: () => void): Disposable;
  retain<T>(id: string, entry: ContributionEntry): ContributionLease<T> | undefined;
}

export interface ContributionScope {
  readonly source: ContributionSource;
  readonly owner?: Lifetime;
}

const empty: readonly ContributionEntry[] = Object.freeze([]);

export function createContributionView<T>(
  id: string,
  resolve: () => ContributionScope | undefined,
): ContributionView<T> {
  function current() {
    const scope = resolve();
    if (scope?.owner && !scope.owner.acceptsWork)
      throw new DougongError(lifetimeDisposedCode, 'Contribution view owner is closed');
    return scope;
  }

  function active() {
    const scope = current();
    if (!scope) throw new DougongError(lifetimeDisposedCode, 'Contribution view has been sealed');
    return scope;
  }

  // Keep the last empty publication stable across store release and terminal sealing.
  let lastEmpty = empty;
  return Object.freeze<ContributionView<T>>({
    get() {
      const snapshot = current()?.source.snapshot(id);
      if (!snapshot) return lastEmpty;
      if (!snapshot.length) lastEmpty = snapshot;
      return snapshot;
    },
    subscribe(listener) {
      const { source, owner } = active();
      if (typeof listener !== 'function')
        throw new TypeError('Contribution subscriber must be a function');
      if (!owner) return source.subscribe(id, listener);
      return owner.registerSynchronousCleanup(() => {
        const subscription = source.subscribe(id, () =>
          owner.acceptsWork ? listener() : undefined,
        );
        return () => subscription[Symbol.dispose]();
      });
    },
    retain(input) {
      const address = captureContributionAddress(input);
      return active().source.retain<T>(id, address);
    },
    async use<Result>(
      input: ContributionEntry,
      callback: (value: T) => Awaitable<Result>,
    ): Promise<Awaited<Result>> {
      if (typeof callback !== 'function')
        throw new TypeError('Contribution callback must be a function');
      const address = captureContributionAddress(input);
      const lease = active().source.retain<T>(id, address);
      if (!lease)
        throw new DougongError(
          contributionUnavailableCode,
          `Contribution ${describeContribution(address)} is not available`,
        );
      try {
        return await callback(lease.value);
      } finally {
        lease[Symbol.dispose]();
      }
    },
  });
}
