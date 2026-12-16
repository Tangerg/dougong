import { DougongError, lifetimeDisposedCode } from "../errors/dougong-error.js";
import type { Lifetime } from "../lifetime/lifetime.js";
import { disposeSymbol } from "../lifetime/resource.js";
import { SnapshotPublisher } from "../observation/snapshot-view.js";
import { describeContribution, type ContributionEntry } from "./contribution-entry.js";
import {
  ContributionViewHandle,
  type ContributionLease,
  type ContributionSource,
  type ContributionView,
  type ContributionViewState,
  type RetainedContribution,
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

interface Claim<T> {
  readonly store: ContributionStore<T>;
  readonly owner: Lifetime;
  value: T;
  // A live claim can change before its next publication. Borrowers use the committed value.
  published?: RetainedContribution<T>;
}

export class ContributionStore<T> implements ContributionSource<T>, SnapshotBatchMember {
  readonly #callbacks: StoreCallbacks;
  readonly #claims = new Map<string, Map<string, Claim<T>>>();
  // The slot keeps its order through updates. Only the published entry escapes the store.
  readonly #published = new Map<ContributionEntry, ContributionEntry>();
  readonly #pending = new Map<ContributionEntry, Claim<T> | undefined>();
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
      const slot = Object.freeze({ installation, key });
      const claims = this.#claims.get(installation) ?? new Map<string, Claim<T>>();
      if (claims.has(key))
        throw new TypeError(`Duplicate contribution ${describeContribution(slot)}`);
      return owner.stage((withdraw) => {
        const claim: Claim<T> = { store: this, owner, value };
        claims.set(key, claim);
        this.#claims.set(installation, claims);
        return ContributionStore.#publication(slot, withdraw, claim);
      });
    } catch (error) {
      this.#releaseIfUnused();
      throw error;
    }
  }

  // A withdrawn handle may outlive the store. Keep only the slot once the claim is revoked.
  static #publication<T>(slot: ContributionEntry, withdraw: () => void, claim: Claim<T>) {
    let active: Claim<T> | undefined = claim;
    return {
      handle: Object.freeze({
        update(value: T) {
          if (!active)
            throw new TypeError(`Contribution ${describeContribution(slot)} has been disposed`);
          if (!active.owner.acceptsWork)
            throw new DougongError(lifetimeDisposedCode, "Contribution owner is closed");
          if (Object.is(active.value, value)) return;
          active.value = value;
          if (active.published) active.store.#invalidate(slot, active);
        },
        [disposeSymbol]: withdraw,
      }) satisfies Contribution<T>,
      publish: () => active!.store.#invalidate(slot, active),
      [disposeSymbol]() {
        const current = active!;
        active = undefined;
        current.store.#remove(slot, current);
      },
    };
  }

  #remove(slot: ContributionEntry, claim: Claim<T>) {
    const claims = this.#claims.get(slot.installation)!;
    claims.delete(slot.key);
    if (!claims.size) this.#claims.delete(slot.installation);
    try {
      if (claim.published) this.#invalidate(slot, undefined);
      else this.#pending.delete(slot);
    } finally {
      this.#releaseIfUnused();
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

  retain({ installation, key }: ContributionEntry): ContributionLease<T> | undefined {
    const claim = this.#claims.get(installation)?.get(key);
    return claim?.published ? claim.owner.tryLease(claim.published) : undefined;
  }

  get snapshot() {
    return this.#publisher.view;
  }

  #invalidate(slot: ContributionEntry, claim: Claim<T> | undefined) {
    this.#pending.set(slot, claim);
    this.#callbacks.invalidate(this);
  }

  publishSnapshot() {
    if (!this.#pending.size) return;
    for (const [slot, claim] of this.#pending) {
      if (claim) {
        const entry = Object.freeze({ ...slot });
        claim.published = { entry, value: claim.value };
        this.#published.set(slot, entry);
      } else this.#published.delete(slot);
    }
    this.#pending.clear();
    this.#publisher.invalidate();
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
