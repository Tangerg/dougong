import { computed, signal, type Readable } from '@dougongjs/reactive';
import { DougongError } from '../errors.js';
import type { LifetimeContext } from '../lifetime/lifetime.js';
import type { Contribution, ContributionEntry, ContributionView } from '../plugin/context.js';
import type { Instance, Instances } from './instance.js';

type Entries = readonly ContributionEntry<unknown>[];

export interface Publication {
  readonly point: string;
  readonly owner: LifetimeContext;
  entry: ContributionEntry<unknown>;
}

/** What is visible at one point. It is kept as long as the same publications are visible there. */
interface Group {
  readonly publications: readonly Publication[];
  readonly entries: Readable<Entries>;
  readonly announceUpdate: () => void;
}

type Groups = ReadonlyMap<string, Group>;

const noEntries: Entries = Object.freeze([]);

export class Contributions {
  readonly #available: () => Instances;
  readonly #visible: Readable<Groups>;
  readonly #announcePublications: () => void;
  #groups: Groups = new Map();

  constructor(available: () => Instances) {
    this.#available = available;
    [this.#visible, this.#announcePublications] = announced(
      () => (this.#groups = groupByPoint(available(), this.#groups)),
    );
  }

  view(point: string): ContributionView<unknown> {
    const follow = () => computed(() => this.#visible.get().get(point)?.entries.get() ?? noEntries);
    return Object.freeze({
      get: () => follow().get(),
      subscribe: (listener) => follow().subscribe(listener),
      use: ({ installation, key }, callback) => {
        const instance = this.#available().get(installation);
        const publication = instance?.contributions.get(addressOf(point, key));
        if (!instance || !publication || publication.owner.signal.aborted)
          throw new DougongError(
            'CONTRIBUTION_UNAVAILABLE',
            `'${installation}' does not contribute '${key}' to '${point}'`,
            { details: { contract: point, installations: [installation] } },
          );
        return instance.borrow(publication.owner, () => callback(publication.entry.value));
      },
    } satisfies ContributionView<unknown>);
  }

  add(
    instance: Instance,
    point: string,
    key: string,
    value: unknown,
    owner: LifetimeContext,
  ): Contribution<unknown> {
    const { id: installation, contributions } = instance;
    const address = addressOf(point, key);
    const describe = (current: unknown) => Object.freeze({ installation, key, value: current });
    const publication: Publication = { point, owner, entry: describe(value) };
    const announceIfAvailable = () => {
      if (this.#available().get(installation) === instance) this.#announcePublications();
    };
    const remove = instance.register(owner, () => {
      if (contributions.has(address))
        throw new TypeError(`'${installation}' already contributes '${key}' to '${point}'`);
      contributions.set(address, publication);
      return () => {
        if (contributions.get(address) !== publication) return;
        contributions.delete(address);
        announceIfAvailable();
      };
    });
    announceIfAvailable();
    return {
      remove,
      update: (next) => {
        publication.entry = describe(next);
        this.#groups.get(point)?.announceUpdate();
      },
    };
  }
}

function addressOf(point: string, key: string) {
  return JSON.stringify([point, key]);
}

function groupByPoint(instances: Instances, previous: Groups): Groups {
  const visible = new Map<string, Publication[]>();
  for (const { contributions } of instances.values())
    for (const publication of contributions.values()) {
      const publications = visible.get(publication.point);
      if (publications) publications.push(publication);
      else visible.set(publication.point, [publication]);
    }
  const groups = new Map<string, Group>();
  for (const [point, publications] of visible) {
    const known = previous.get(point);
    const unchanged = known && sameItems(known.publications, publications);
    groups.set(point, unchanged ? known : createGroup(publications));
  }
  return groups;
}

function createGroup(publications: readonly Publication[]): Group {
  const [entries, announceUpdate] = announced(
    () => Object.freeze(publications.map(({ entry }) => entry)),
    sameItems,
  );
  return { publications, entries, announceUpdate };
}

function sameItems<Item>(previous: readonly Item[], next: readonly Item[]) {
  return previous.length === next.length && previous.every((item, index) => item === next[index]);
}

/** Follows data outside of signals from the start. Whoever changes the data has to announce it. */
function announced<T>(
  calculate: () => T,
  equals?: (previous: T, next: T) => boolean,
): readonly [value: Readable<T>, announce: () => void] {
  const [change, setChange] = signal({});
  const value = computed(() => {
    change.get();
    return calculate();
  }, equals);
  value.subscribe(() => {});
  return [value, () => setChange({})];
}
