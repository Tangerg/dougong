import { computed, signal, type Readable } from '@dougongjs/reactive';
import { DougongError } from '../errors.js';
import { register, type LifetimeContext } from '../lifetime/lifetime.js';
import type { Contribution, ContributionEntry, ContributionView } from '../plugin/context.js';
import type { Instance, Instances } from './instance.js';

export interface Publication {
  readonly owner: LifetimeContext;
  entry: ContributionEntry<unknown>;
}

interface Point {
  readonly view: ContributionView<unknown>;
  readonly announceUpdate: () => void;
}

export class Contributions {
  readonly #available: () => Instances;
  readonly #published: Readable<ReadonlyMap<string, readonly Publication[]>>;
  readonly #announcePublished: () => void;
  readonly #points = new Map<string, Point>();

  constructor(available: () => Instances) {
    this.#available = available;
    [this.#published, this.#announcePublished] = announced(() => groupByPoint(available()));
  }

  view(point: string): ContributionView<unknown> {
    return this.#point(point).view;
  }

  add(
    instance: Instance,
    point: string,
    key: string,
    value: unknown,
    owner: LifetimeContext,
  ): Contribution<unknown> {
    const { id: installation, contributions } = instance;
    const publications = contributions.get(point) ?? new Map<string, Publication>();
    if (publications.has(key))
      throw new TypeError(`'${installation}' already contributes '${key}' to '${point}'`);
    const describe = (current: unknown) => Object.freeze({ installation, key, value: current });
    const publication: Publication = { owner, entry: describe(value) };
    const announceIfAvailable = () => {
      if (this.#available().get(installation) === instance) this.#announcePublished();
    };
    const remove = register(owner, () => {
      contributions.set(point, publications);
      publications.set(key, publication);
      return () => {
        if (publications.get(key) !== publication) return;
        publications.delete(key);
        announceIfAvailable();
      };
    });
    announceIfAvailable();
    return {
      remove,
      update: (next) => {
        const { announceUpdate } = this.#point(point);
        publication.entry = describe(next);
        announceUpdate();
      },
    };
  }

  #point(id: string): Point {
    const known = this.#points.get(id);
    if (known) return known;
    const [entries, announceUpdate] = announced(() => {
      const publications = this.#published.get().get(id) ?? [];
      return Object.freeze(publications.map(({ entry }) => entry));
    }, sameEntries);
    const view = Object.freeze({
      ...entries,
      use: ({ installation, key }, callback) => {
        const instance = this.#available().get(installation);
        const publication = instance?.contributions.get(id)?.get(key);
        if (!instance || !publication)
          throw new DougongError(
            'CONTRIBUTION_UNAVAILABLE',
            `'${installation}' does not contribute '${key}' to '${id}'`,
            { details: { contract: id, installations: [installation] } },
          );
        return instance.borrow(publication.owner, () => callback(publication.entry.value));
      },
    } satisfies ContributionView<unknown>);
    const point = { view, announceUpdate };
    this.#points.set(id, point);
    return point;
  }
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

function groupByPoint(instances: Instances): ReadonlyMap<string, readonly Publication[]> {
  const groups = new Map<string, Publication[]>();
  for (const { contributions } of instances.values())
    for (const [point, publications] of contributions) {
      const group = groups.get(point) ?? [];
      for (const publication of publications.values()) group.push(publication);
      groups.set(point, group);
    }
  return groups;
}

function sameEntries(
  previous: readonly ContributionEntry<unknown>[],
  next: readonly ContributionEntry<unknown>[],
) {
  return previous.length === next.length && previous.every((entry, index) => entry === next[index]);
}
