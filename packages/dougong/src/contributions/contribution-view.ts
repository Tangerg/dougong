import {
  DougongError,
  lifetimeDisposedCode,
  contributionUnavailableCode,
} from "../errors/dougong-error.js";
import type { Lifetime } from "../lifetime/lifetime.js";
import { disposeSymbol, type Awaitable } from "../lifetime/resource.js";
import type { SnapshotView } from "../observation/snapshot-view.js";
import {
  captureContributionAddress,
  describeContribution,
  type ContributionEntry,
} from "./contribution-entry.js";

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

export interface ContributionSource<T> extends Pick<ContributionView<T>, "retain"> {
  readonly snapshot: SnapshotView<ReadonlyArray<ContributionEntry>>;
}

interface ActiveViewBinding<T> {
  readonly phase: "active";
  readonly source: ContributionSource<T>;
  readonly owner?: Lifetime;
}

interface SealedViewBinding {
  readonly phase: "sealed";
  readonly snapshot: ReadonlyArray<ContributionEntry>;
}

// Revocable bindings prevent a retained view from keeping its released store alive.
export interface ContributionViewState<T> {
  binding: ActiveViewBinding<T> | SealedViewBinding | undefined;
}

export class ContributionViewHandle<T> implements ContributionView<T> {
  readonly #state: ContributionViewState<T>;
  readonly get: ContributionView<T>["get"];
  readonly subscribe: ContributionView<T>["subscribe"];
  readonly use: ContributionView<T>["use"];
  readonly retain: ContributionView<T>["retain"];

  constructor(state: ContributionViewState<T>) {
    this.#state = state;
    this.get = () => this.#read();
    this.subscribe = (listener) => this.#subscribe(listener);
    this.use = async <Result>(
      input: ContributionEntry,
      callback: (value: T) => Awaitable<Result>,
    ): Promise<Awaited<Result>> => {
      if (typeof callback !== "function")
        throw new TypeError("Contribution callback must be a function");
      const address = captureContributionAddress(input);
      const lease = this.#requireBinding().source.retain(address);
      if (!lease)
        throw new DougongError(
          contributionUnavailableCode,
          `Contribution ${describeContribution(address)} is not available`,
        );
      try {
        return await callback(lease.value);
      } finally {
        lease[disposeSymbol]();
      }
    };
    this.retain = (input) => {
      const address = captureContributionAddress(input);
      return this.#requireBinding().source.retain(address);
    };
    Object.freeze(this);
  }

  #read() {
    const current = this.#state.binding;
    if (current?.phase === "sealed") return current.snapshot;
    return this.#requireBinding().source.snapshot.get();
  }

  #subscribe(listener: () => void) {
    const { source, owner } = this.#requireBinding();
    if (typeof listener !== "function")
      throw new TypeError("Contribution subscriber must be a function");
    if (!owner) return source.snapshot.subscribe(listener);
    return owner.registerSynchronousCleanup(() => {
      const subscription = source.snapshot.subscribe(() => {
        if (owner.acceptsWork) return listener();
      });
      return () => subscription[disposeSymbol]();
    });
  }

  #requireBinding() {
    const binding = this.#state.binding;
    if (!binding)
      throw new DougongError(lifetimeDisposedCode, "Contribution view has been disposed");
    if (binding.phase === "sealed")
      throw new DougongError(lifetimeDisposedCode, "Contribution view has been sealed");
    if (binding.owner && !binding.owner.acceptsWork) {
      throw new DougongError(lifetimeDisposedCode, "Contribution view owner is closed");
    }
    return binding;
  }
}
