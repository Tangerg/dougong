import {
  DougongError,
  contributionUnavailableCode,
  lifetimeDisposedCode,
} from "../errors/dougong-error.js";
import type { Lifetime } from "../lifetime/lifetime.js";
import { disposeSymbol, type Awaitable } from "../lifetime/resource.js";
import { SnapshotPublisher } from "../observation/snapshot-view.js";
import {
  captureContributionEntry,
  describeContribution,
  type ContributionEntry,
} from "./contribution-entry.js";
import {
  ContributionViewHandle,
  type ContributionLease,
  type ContributionSource,
  type ContributionView,
  type ContributionViewState,
} from "./contribution-view.js";

export interface Contribution<T> extends Disposable {
  readonly update: (value: T) => void;
}

// The registry batches snapshot publication and forgets released stores; it needs nothing else.
export interface SnapshotBatchMember {
  publishSnapshot(): void;
}

interface StoreCallbacks {
  readonly invalidate: (store: SnapshotBatchMember) => void;
  readonly release: (store: SnapshotBatchMember) => void;
}

function contributionPublication<T>(
  entry: ContributionEntry,
  withdraw: () => void,
  operations: { update(value: T): void; publish(): void; remove(): void },
) {
  let active: typeof operations | undefined = operations;
  return {
    handle: Object.freeze({
      update(value: T) {
        if (!active)
          throw new TypeError(`Contribution ${describeContribution(entry)} has been disposed`);
        active.update(value);
      },
      [disposeSymbol]: withdraw,
    }) satisfies Contribution<T>,
    // Lifetime invokes these hooks only while it owns the publication. A failed withdrawal
    // keeps its receipt, so revoke the whole binding before notifying the store.
    publish: () => active!.publish(),
    [disposeSymbol]() {
      const current = active!;
      active = undefined;
      current.remove();
    },
  };
}

interface Claim<T> {
  readonly entry: ContributionEntry;
  readonly owner: Lifetime;
  value: T;
  // A live claim can change before its next publication. Borrowers use the committed value.
  publication: "staged" | "queued" | { readonly value: T };
}

export class ContributionStore<T> implements ContributionSource<T>, SnapshotBatchMember {
  readonly #callbacks: StoreCallbacks;
  readonly #claims = new Map<string, Claim<T>>();
  readonly #published = new Map<string, ContributionEntry>();
  readonly #pending = new Set<string>();
  readonly #publisher: SnapshotPublisher<ReadonlyArray<ContributionEntry>>;
  #views = 0;
  #hostView:
    { readonly view: ContributionView<T>; readonly state: ContributionViewState<T> } | undefined;
  #released = false;

  constructor(callbacks: StoreCallbacks, report: (error: unknown) => void) {
    this.#callbacks = callbacks;
    this.#publisher = new SnapshotPublisher(
      () => Object.freeze([...this.#published.values()]),
      report,
    );
  }

  stage(installation: string, key: string, value: T, owner: Lifetime): Contribution<T> {
    // A failed claim can create a zero-reference store without a cleanup to release it.
    try {
      const { entry, id } = captureContributionEntry({ installation, key });
      if (this.#claims.has(id))
        throw new TypeError(`Duplicate contribution ${describeContribution(entry)}`);
      return owner.stage((withdraw) => {
        const claim: Claim<T> = { entry, owner, value, publication: "staged" };
        this.#claims.set(id, claim);
        return contributionPublication<T>(entry, withdraw, {
          update: (next) => this.#updateClaim(id, claim, next),
          publish: () => this.#publishClaim(id, claim),
          remove: () => this.#removeClaim(id, claim),
        });
      });
    } catch (error) {
      this.#releaseIfUnused();
      throw error;
    }
  }

  view(owner: Lifetime): ContributionView<T> {
    const state: ContributionViewState<T> = {
      binding: { phase: "active", source: this, owner },
    };
    owner.registerSynchronousCleanup(() => {
      this.#views++;
      return () => {
        state.binding = undefined;
        this.#views--;
        this.#releaseIfUnused();
      };
    });
    return new ContributionViewHandle(state);
  }

  // Host-owned views pin the store because application code has no Lifetime from which to lease one.
  hostView(): ContributionView<T> {
    if (!this.#hostView) {
      const state: ContributionViewState<T> = { binding: { phase: "active", source: this } };
      this.#hostView = { state, view: new ContributionViewHandle(state) };
    }
    return this.#hostView.view;
  }

  sealHostView() {
    const current = this.#hostView;
    if (!current) return;
    this.#hostView = undefined;
    current.state.binding = { phase: "sealed", snapshot: this.snapshot.get() };
    this.#releaseIfUnused();
  }

  async use<Result>(
    entry: ContributionEntry,
    callback: (value: T) => Awaitable<Result>,
  ): Promise<Awaited<Result>> {
    const lease = this.retain(entry);
    if (!lease)
      throw new DougongError(
        contributionUnavailableCode,
        `Contribution ${describeContribution(entry)} is not available`,
      );
    try {
      return await callback(lease.value);
    } finally {
      lease[disposeSymbol]();
    }
  }

  retain(entry: ContributionEntry): ContributionLease<T> | undefined {
    const claim = this.#claims.get(captureContributionEntry(entry).id);
    if (!claim || typeof claim.publication !== "object") return undefined;
    return claim.owner.tryLease(claim.publication.value);
  }

  get snapshot() {
    return this.#publisher.view;
  }

  #publishClaim(id: string, claim: Claim<T>) {
    if (claim.publication !== "staged") return;
    claim.publication = "queued";
    // A replacement may reuse an ID withdrawn earlier in this batch. Its new publication
    // determines its position relative to other additions.
    this.#pending.delete(id);
    this.#invalidate(id);
  }

  #updateClaim(id: string, claim: Claim<T>, value: T) {
    if (!claim.owner.acceptsWork)
      throw new DougongError(lifetimeDisposedCode, "Contribution owner is closed");
    if (Object.is(claim.value, value)) return;
    claim.value = value;
    if (claim.publication !== "staged") this.#invalidate(id);
  }

  #removeClaim(id: string, claim: Claim<T>) {
    try {
      this.#claims.delete(id);
      if (claim.publication !== "staged") this.#invalidate(id);
    } finally {
      this.#releaseIfUnused();
    }
  }

  #invalidate(id: string) {
    this.#pending.add(id);
    this.#callbacks.invalidate(this);
  }

  publishSnapshot() {
    let changed = false;
    for (const id of this.#pending) {
      const claim = this.#claims.get(id);
      if (!claim || claim.publication === "staged") {
        if (this.#published.delete(id)) changed = true;
        continue;
      }
      if (claim.publication === "queued") {
        this.#published.delete(id);
        this.#published.set(id, claim.entry);
      }
      claim.publication = { value: claim.value };
      changed = true;
    }
    this.#pending.clear();
    if (changed) this.#publisher.invalidate();
  }

  // Owned subscriptions close before their view's Lifetime releases the store.
  #releaseIfUnused() {
    if (this.#released || this.#hostView || this.#claims.size || this.#views) return;
    this.#released = true;
    try {
      this.#publisher[disposeSymbol]();
    } finally {
      this.#callbacks.release(this);
    }
  }
}
