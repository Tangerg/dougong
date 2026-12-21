import { DougongError, lifetimeDisposedCode } from '../errors/dougong-error.js';
import type { Lifetime } from '../lifetime/lifetime.js';
import { SnapshotSubscriptions } from '../observation/snapshot-view.js';
import { describeContribution, type ContributionEntry } from './contribution-entry.js';
import type { ContributionLease } from './contribution-view.js';

export interface Contribution<T> extends Disposable {
  readonly update: (value: T) => void;
}

// The registry batches snapshot publication and forgets released stores; it needs nothing else.
export interface PublicationBatchMember {
  commitPublications(): void;
}

interface StoreCallbacks {
  readonly report: (error: unknown) => void;
  readonly defer: (store: PublicationBatchMember) => boolean;
  readonly release: (store: PublicationBatchMember) => void;
}

interface Claim<T> {
  readonly store: ContributionStore<T>;
  readonly owner: Lifetime;
  readonly slot: ContributionEntry;
  value: T;
}

type PublicationChange<T> = 'add' | 'remove' | { readonly previous: T };

export class ContributionStore<T> implements PublicationBatchMember {
  #callbacks: StoreCallbacks | undefined;
  readonly #claims = new Map<string, Map<string, Claim<T>>>();
  // The slot keeps its order through updates. Only the published entry escapes the store.
  readonly #published = new Map<ContributionEntry, ContributionEntry>();
  #pending: Map<ContributionEntry, PublicationChange<T>> | undefined;
  #snapshot: readonly ContributionEntry[] | undefined;
  #subscriptions: SnapshotSubscriptions | undefined;

  constructor(callbacks: StoreCallbacks) {
    this.#callbacks = callbacks;
  }

  stage(installation: string, key: string, value: T, owner: Lifetime): Contribution<T> {
    // A failed claim can create a zero-reference store without a cleanup to release it.
    try {
      const slot = { installation, key };
      const claims = this.#claims.get(installation) ?? new Map<string, Claim<T>>();
      if (claims.has(key))
        throw new TypeError(`Duplicate contribution ${describeContribution(slot)}`);
      return owner.stage((withdraw) => {
        const claim: Claim<T> = { store: this, owner, slot, value };
        claims.set(key, claim);
        this.#claims.set(installation, claims);
        return ContributionStore.#publication(claim, withdraw);
      });
    } catch (error) {
      this.#releaseIfUnused();
      throw error;
    }
  }

  // A withdrawn handle may outlive the store. Keep only the slot once the claim is revoked.
  static #publication<T>(claim: Claim<T>, withdraw: () => void) {
    const { slot } = claim;
    let active: Claim<T> | undefined = claim;
    return {
      handle: Object.freeze({
        update(value: T) {
          if (!active)
            throw new TypeError(`Contribution ${describeContribution(slot)} has been disposed`);
          if (!active.owner.acceptsWork)
            throw new DougongError(lifetimeDisposedCode, 'Contribution owner is closed');
          if (Object.is(active.value, value)) return;
          const previous = active.value;
          active.value = value;
          if (active.store.#published.has(slot)) active.store.#change(slot, { previous });
        },
        [Symbol.dispose]: withdraw,
      }) satisfies Contribution<T>,
      publish: () => active!.store.#change(slot, 'add'),
      [Symbol.dispose]() {
        const current = active!;
        active = undefined;
        current.store.#remove(slot);
      },
    };
  }

  #remove(slot: ContributionEntry) {
    const claims = this.#claims.get(slot.installation)!;
    claims.delete(slot.key);
    if (!claims.size) this.#claims.delete(slot.installation);
    if (this.#published.has(slot)) this.#change(slot, 'remove');
    else {
      this.#pending?.delete(slot);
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
    if (!claim) return undefined;
    const entry = this.#published.get(claim.slot);
    if (!entry) return undefined;
    const pending = this.#pending?.get(claim.slot);
    const value = typeof pending === 'object' ? pending.previous : claim.value;
    return claim.owner.tryLease({ entry, value });
  }

  get snapshot() {
    if (this.#published.size) this.#snapshot ??= Object.freeze([...this.#published.values()]);
    return this.#snapshot;
  }

  #change(slot: ContributionEntry, change: PublicationChange<T>) {
    if (this.#pending || this.#callbacks!.defer(this)) {
      const pending = (this.#pending ??= new Map());
      // Across several writes, borrowers still see the value before the first one.
      // Withdrawal stops lending immediately and drops that value.
      if (change === 'remove' || !pending.has(slot)) pending.set(slot, change);
      return;
    }
    this.#commit(slot, change);
    this.#notify();
  }

  commitPublications() {
    const pending = this.#pending!;
    this.#pending = undefined;
    if (!pending.size) return;
    for (const [slot, change] of pending) this.#commit(slot, change);
    this.#notify();
  }

  #commit(slot: ContributionEntry, change: PublicationChange<T>) {
    if (change === 'remove') this.#published.delete(slot);
    else this.#published.set(slot, Object.freeze({ ...slot }));
  }

  #notify() {
    this.#snapshot = this.#published.size ? undefined : Object.freeze([]);
    if (this.#subscriptions) this.#subscriptions.invalidate();
    else this.#releaseIfUnused();
  }

  // A deferred withdrawal stays visible to every reader until the transaction commits.
  #releaseIfUnused() {
    const callbacks = this.#callbacks;
    if (!callbacks || this.#subscriptions || this.#claims.size || this.#pending?.size) return;
    this.#callbacks = undefined;
    callbacks.release(this);
  }
}
