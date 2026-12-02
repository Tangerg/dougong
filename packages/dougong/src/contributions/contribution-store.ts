import {
  DougongError,
  contributionUnavailableCode,
  lifetimeDisposedCode,
} from "../contracts/errors.js";
import type { Lifetime } from "../lifetime/lifetime.js";
import {
  disposeSymbol,
  type Disposable,
  type Publication,
  type Awaitable,
} from "../contracts/resource.js";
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

class ContributionRecord<T> implements Publication {
  #store: ContributionStore<T> | undefined;
  readonly #id: string;
  readonly handle: Contribution<T>;

  constructor(store: ContributionStore<T>, id: string, withdraw: () => void) {
    this.#id = id;
    this.#store = store;
    this.handle = Object.freeze({ update: this.#update.bind(this), [disposeSymbol]: withdraw });
  }

  publish() {
    this.#store?.publishClaim(this.#id, this);
  }

  #update(value: T) {
    const store = this.#store;
    if (!store) throw new TypeError(`Contribution '${this.#id}' has been disposed`);
    store.updateClaim(this.#id, this, value);
  }

  [disposeSymbol]() {
    const store = this.#store;
    this.#store = undefined;
    store?.removeContribution(this.#id, this);
  }
}

interface ContributionValue<T> {
  readonly value: T;
}

interface Claim<T> {
  readonly contribution: ContributionRecord<T>;
  readonly owner: Lifetime;
  current: ContributionValue<T>;
  // An update replaces current. Readers keep borrowing publication until the snapshot commits.
  publication: "staged" | "queued" | ContributionValue<T>;
}

export class ContributionStore<T> implements ContributionSource<T>, SnapshotBatchMember {
  readonly #callbacks: StoreCallbacks;
  readonly #claims = new Map<string, Claim<T>>();
  readonly #publisher: SnapshotPublisher<ReadonlyArray<string>>;
  #snapshot: ReadonlyArray<string> = Object.freeze([]);
  #views = 0;
  #subscriptions = 0;
  #hostView:
    { readonly view: ContributionView<T>; readonly state: ContributionViewState<T> } | undefined;
  #released = false;

  constructor(callbacks: StoreCallbacks, report: (error: unknown) => void) {
    this.#callbacks = callbacks;
    this.#publisher = new SnapshotPublisher(() => this.#snapshot, report);
  }

  stage(id: string, value: T, owner: Lifetime, remember: () => void): Contribution<T> {
    // A failed claim can create a zero-reference store without a cleanup to release it.
    try {
      if (this.#claims.has(id)) throw new TypeError(`Duplicate contribution '${id}'`);
      return owner.stage((withdraw) => {
        remember();
        const contribution = new ContributionRecord<T>(this, id, withdraw);
        this.#claims.set(id, { contribution, owner, current: { value }, publication: "staged" });
        return contribution;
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
    current.state.binding = { phase: "sealed", snapshot: this.#snapshot };
    this.#releaseIfUnused();
  }

  use<Result>(id: string, callback: (value: T) => Awaitable<Result>): Promise<Awaited<Result>> {
    const { owner, value } = this.#requirePublished(id);
    return owner.borrow(() => callback(value));
  }

  retain(id: string): ContributionLease<T> {
    const { owner, value } = this.#requirePublished(id);
    return owner.lease((release) => Object.freeze({ value, [disposeSymbol]: release }));
  }

  #requirePublished(id: string) {
    const claim = this.#claims.get(id);
    if (!claim || typeof claim.publication !== "object")
      throw new DougongError(contributionUnavailableCode, `Contribution '${id}' is not available`);
    return { owner: claim.owner, value: claim.publication.value };
  }

  snapshot() {
    return this.#publisher.view.get();
  }

  subscribe(listener: () => void, owner?: Lifetime) {
    if (!owner) return this.#publisher.view.subscribe(listener);
    return owner.registerSynchronousCleanup(() => {
      const subscription = this.#publisher.view.subscribe(listener);
      this.#subscriptions++;
      return () => {
        try {
          subscription[disposeSymbol]();
        } finally {
          this.#subscriptions--;
          this.#releaseIfUnused();
        }
      };
    });
  }

  publishClaim(id: string, contribution: ContributionRecord<T>) {
    const claim = this.#requireClaim(id, contribution);
    if (claim.publication !== "staged") return;
    claim.publication = "queued";
    // Publication order is snapshot order, so a newly published claim moves behind earlier ones.
    this.#claims.delete(id);
    this.#claims.set(id, claim);
    this.#callbacks.invalidate(this);
  }

  updateClaim(id: string, contribution: ContributionRecord<T>, value: T) {
    const claim = this.#requireClaim(id, contribution);
    if (!claim.owner.acceptsWork)
      throw new DougongError(lifetimeDisposedCode, "Contribution owner is closed");
    if (Object.is(claim.current.value, value)) return;
    claim.current = { value };
    if (claim.publication !== "staged") this.#callbacks.invalidate(this);
  }

  removeContribution(id: string, contribution: ContributionRecord<T>) {
    const claim = this.#requireClaim(id, contribution);
    try {
      this.#claims.delete(id);
      if (claim.publication !== "staged") this.#callbacks.invalidate(this);
    } finally {
      this.#releaseIfUnused();
    }
  }

  publishSnapshot() {
    const ids: string[] = [];
    let changed = false;
    for (const [id, claim] of this.#claims) {
      if (claim.publication === "staged") continue;
      if (claim.publication !== claim.current || this.#snapshot[ids.length] !== id) changed = true;
      ids.push(id);
      claim.publication = claim.current;
    }
    if (!changed && ids.length === this.#snapshot.length) return;
    // A snapshot may outlive the generation. Only the store lends its executable values.
    this.#snapshot = Object.freeze(ids);
    this.#publisher.invalidate();
  }

  #requireClaim(id: string, contribution: ContributionRecord<T>) {
    const claim = this.#claims.get(id);
    if (claim?.contribution !== contribution) {
      throw new Error(`Contribution '${id}' is not the current claim`);
    }
    return claim;
  }

  // A store stays reachable while claims, views or subscriptions can still use it. Seal release
  // before disposing the publisher because disposal can reenter the release check.
  #releaseIfUnused() {
    if (
      this.#released ||
      this.#hostView ||
      this.#claims.size ||
      this.#subscriptions ||
      this.#views
    ) {
      return;
    }
    this.#released = true;
    try {
      this.#publisher[disposeSymbol]();
    } finally {
      this.#callbacks.release(this);
    }
  }
}
