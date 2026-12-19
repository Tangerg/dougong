import { DougongError, lifetimeDisposedCode } from "../errors/dougong-error.js";
import type { Lifetime } from "../lifetime/lifetime.js";
import { SnapshotSubscriptions } from "../observation/snapshot-view.js";
import { describeContribution, type ContributionEntry } from "./contribution-entry.js";
import type { ContributionLease, RetainedContribution } from "./contribution-view.js";

export interface Contribution<T> extends Disposable {
  readonly update: (value: T) => void;
}

// The registry batches snapshot publication and forgets released stores; it needs nothing else.
export interface SnapshotBatchMember {
  publishSnapshot(): void;
}

interface StoreCallbacks {
  readonly report: (error: unknown) => void;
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

export class ContributionStore<T> implements SnapshotBatchMember {
  #callbacks: StoreCallbacks | undefined;
  readonly #claims = new Map<string, Map<string, Claim<T>>>();
  // The slot keeps its order through updates. Only the published entry escapes the store.
  readonly #published = new Map<ContributionEntry, ContributionEntry>();
  readonly #pending = new Map<ContributionEntry, Claim<T> | undefined>();
  #snapshot: readonly ContributionEntry[] | undefined;
  #subscriptions: SnapshotSubscriptions | undefined;

  constructor(callbacks: StoreCallbacks) {
    this.#callbacks = callbacks;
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
        [Symbol.dispose]: withdraw,
      }) satisfies Contribution<T>,
      publish: () => active!.store.#invalidate(slot, active),
      [Symbol.dispose]() {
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
    if (claim.published) this.#invalidate(slot, undefined);
    else {
      this.#pending.delete(slot);
      this.#releaseIfUnused();
    }
  }

  subscribe(listener: () => void) {
    this.#subscriptions ??= new SnapshotSubscriptions(this.#callbacks!.report, () => {
      this.#subscriptions = undefined;
      this.#releaseIfUnused();
    });
    return this.#subscriptions.subscribe(listener);
  }

  seal() {
    this.#subscriptions?.[Symbol.dispose]();
  }

  retain({ installation, key }: ContributionEntry): ContributionLease<T> | undefined {
    const claim = this.#claims.get(installation)?.get(key);
    return claim?.published ? claim.owner.tryLease(claim.published) : undefined;
  }

  get snapshot() {
    if (this.#published.size) this.#snapshot ??= Object.freeze([...this.#published.values()]);
    return this.#snapshot;
  }

  #invalidate(slot: ContributionEntry, claim: Claim<T> | undefined) {
    this.#pending.set(slot, claim);
    this.#callbacks!.invalidate(this);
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
    this.#snapshot = this.#published.size ? undefined : Object.freeze([]);
    if (this.#subscriptions) this.#subscriptions.invalidate();
    else this.#releaseIfUnused();
  }

  // A deferred withdrawal stays visible to every reader until the transaction commits.
  #releaseIfUnused() {
    const callbacks = this.#callbacks;
    if (!callbacks || this.#subscriptions || this.#claims.size || this.#pending.size) return;
    this.#callbacks = undefined;
    callbacks.release(this);
  }
}
