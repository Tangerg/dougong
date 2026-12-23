import { contractId, type ExtensionPoint } from '../contracts/contracts.js';
import type { Lifetime, LifetimeContext } from '../lifetime/lifetime.js';
import type { Publications } from '../lifetime/publications.js';
import { assertTrimmedText } from '../primitives/text.js';
import {
  ContributionStore,
  type Contribution,
  type PublicationBatchMember,
} from './contribution-store.js';
import type { ContributionEntry } from './contribution-entry.js';
import { createContributionView, type ContributionScope } from './contribution-view.js';

export interface ContributionOperations {
  readonly add: <T>(
    token: ExtensionPoint<T>,
    key: string,
    value: T,
    lifetime?: LifetimeContext,
  ) => Contribution<T>;
}

export class ContributionRegistry {
  readonly #stores = new Map<string, ContributionStore<unknown>>();
  readonly #host: { scope: ContributionScope | undefined } = { scope: { source: this } };
  #pending: Set<PublicationBatchMember> | undefined;
  readonly #report: (error: unknown) => void;

  constructor(report: (error: unknown) => void) {
    this.#report = report;
  }

  store<T = unknown>(id: string): ContributionStore<T> {
    const current = this.#stores.get(id);
    if (current) return current as ContributionStore<T>;
    const store = new ContributionStore<T>({
      report: this.#report,
      defer: (item) => {
        if (!this.#pending) return false;
        this.#pending.add(item);
        return true;
      },
      release: (item) => {
        this.#pending?.delete(item);
        this.#stores.delete(id);
      },
    });
    this.#stores.set(id, store as ContributionStore<unknown>);
    return store;
  }

  view<T>(id: string, owner?: Lifetime) {
    const host = this.#host;
    return createContributionView<T>(
      id,
      owner ? owner.bind({ source: this, owner }) : () => host.scope,
    );
  }

  snapshot(id: string) {
    return this.#stores.get(id)?.snapshot;
  }

  retain<T>(id: string, entry: ContributionEntry) {
    const store = this.#stores.get(id) as ContributionStore<T> | undefined;
    return store?.retain(entry);
  }

  subscribe(id: string, listener: () => void) {
    return this.store(id).subscribe(listener);
  }

  sealHostViews() {
    this.#host.scope = undefined;
    for (const store of this.#stores.values()) store.seal();
  }

  scope(owner: Lifetime, publications: Publications, installation: string): ContributionOperations {
    const binding = owner.bind({ registry: this, owner, publications, installation });
    return Object.freeze<ContributionOperations>({
      add<T>(token: ExtensionPoint<T>, key: string, value: T, lifetime?: LifetimeContext) {
        const id = contractId(token, 'extensionPoint');
        assertTrimmedText(key, 'Contribution key');
        const scope = binding();
        const target = scope.owner.resolveOwner(lifetime);
        const slot = { installation: scope.installation, key };
        return scope.registry.store<T>(id).add(slot, value, target, scope.publications);
      },
    });
  }

  deferPublication() {
    // Each Engine transition owns one set until it publishes the contribution and Host snapshots together.
    const pending = new Set<PublicationBatchMember>();
    this.#pending = pending;
    return () => {
      this.#pending = undefined;
      for (const store of pending) store.commitPublications();
    };
  }
}
