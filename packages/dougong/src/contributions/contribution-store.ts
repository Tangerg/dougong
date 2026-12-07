import {
  DougongError,
  contributionUnavailableCode,
  lifetimeDisposedCode,
} from "../errors/dougong-error.js";
import type { Lifetime } from "../lifetime/lifetime.js";
import { disposeSymbol, type Awaitable } from "../lifetime/resource.js";
import { SnapshotPublisher } from "../observation/snapshot-view.js";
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
  id: string,
  withdraw: () => void,
  operations: { update(value: T): void; publish(): void; remove(): void },
) {
  let active: typeof operations | undefined = operations;
  return {
    handle: Object.freeze({
      update(value: T) {
        if (!active) throw new TypeError(`Contribution '${id}' has been disposed`);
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
  readonly owner: Lifetime;
  value: T;
  // A live claim can change before its next publication. Borrowers use the committed value.
  publication: "staged" | "queued" | { readonly value: T };
}

export class ContributionStore<T> implements ContributionSource<T>, SnapshotBatchMember {
  readonly #callbacks: StoreCallbacks;
  readonly #claims = new Map<string, Claim<T>>();
  readonly #publishedIds = new Set<string>();
  readonly #pending = new Set<string>();
  readonly #publisher: SnapshotPublisher<ReadonlyArray<string>>;
  #views = 0;
  #hostView:
    { readonly view: ContributionView<T>; readonly state: ContributionViewState<T> } | undefined;
  #released = false;

  constructor(callbacks: StoreCallbacks, report: (error: unknown) => void) {
    this.#callbacks = callbacks;
    this.#publisher = new SnapshotPublisher(() => Object.freeze([...this.#publishedIds]), report);
  }

  stage(id: string, value: T, owner: Lifetime): Contribution<T> {
    // A failed claim can create a zero-reference store without a cleanup to release it.
    try {
      if (this.#claims.has(id)) throw new TypeError(`Duplicate contribution '${id}'`);
      return owner.stage((withdraw) => {
        const claim: Claim<T> = { owner, value, publication: "staged" };
        this.#claims.set(id, claim);
        return contributionPublication<T>(id, withdraw, {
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
    id: string,
    callback: (value: T) => Awaitable<Result>,
  ): Promise<Awaited<Result>> {
    const lease = this.retain(id);
    if (!lease)
      throw new DougongError(contributionUnavailableCode, `Contribution '${id}' is not available`);
    try {
      return await callback(lease.value);
    } finally {
      lease[disposeSymbol]();
    }
  }

  retain(id: string): ContributionLease<T> | undefined {
    const claim = this.#claims.get(id);
    if (!claim || typeof claim.publication !== "object") return undefined;
    const { value } = claim.publication;
    return claim.owner.tryLease((release) => Object.freeze({ value, [disposeSymbol]: release }));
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
        if (this.#publishedIds.delete(id)) changed = true;
        continue;
      }
      if (claim.publication === "queued") {
        this.#publishedIds.delete(id);
        this.#publishedIds.add(id);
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
