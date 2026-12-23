import { computed, signal, type Readable } from '@dougongjs/reactive';
import { DougongError } from '../errors.js';
import { register, type LifetimeContext } from '../lifetime/lifetime.js';
import type { Contribution, ContributionEntry, ContributionView } from '../plugin/context.js';
import type { Instance, Instances } from './instance.js';

export interface Publication {
  readonly owner: LifetimeContext;
  entry: ContributionEntry<unknown>;
}

type Entries = readonly ContributionEntry<unknown>[];

export class Contributions {
  readonly #available: () => Instances;
  readonly #entries: Readable<ReadonlyMap<string, Entries>>;
  readonly #setChange: (change: object) => void;
  readonly #views = new Map<string, ContributionView<unknown>>();

  constructor(available: () => Instances) {
    const [change, setChange] = signal({});
    this.#available = available;
    this.#setChange = setChange;
    this.#entries = keepUpToDate(
      computed(() => {
        change.get();
        return collectEntries(available());
      }),
    );
  }

  view(point: string): ContributionView<unknown> {
    const known = this.#views.get(point);
    if (known) return known;
    const entries = keepUpToDate(computed(() => this.#entries.get().get(point) ?? [], sameEntries));
    const view = Object.freeze({
      ...entries,
      use: ({ installation, key }, callback) => {
        const instance = this.#available().get(installation);
        const publication = instance?.contributions.get(point)?.get(key);
        if (!instance || !publication)
          throw new DougongError(
            'CONTRIBUTION_UNAVAILABLE',
            `'${installation}' does not contribute '${key}' to '${point}'`,
            { details: { contract: point, installations: [installation] } },
          );
        return instance.borrow(publication.owner, () => callback(publication.entry.value));
      },
    } satisfies ContributionView<unknown>);
    this.#views.set(point, view);
    return view;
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
      if (this.#available().get(installation) === instance) this.#setChange({});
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
        publication.entry = describe(next);
        announceIfAvailable();
      },
    };
  }
}

function keepUpToDate<T>(value: Readable<T>): Readable<T> {
  value.subscribe(() => {});
  return value;
}

function collectEntries(instances: Instances): ReadonlyMap<string, Entries> {
  const collected = new Map<string, ContributionEntry<unknown>[]>();
  for (const { contributions } of instances.values())
    for (const [point, publications] of contributions) {
      const entries = collected.get(point) ?? [];
      for (const { entry } of publications.values()) entries.push(entry);
      collected.set(point, entries);
    }
  for (const entries of collected.values()) Object.freeze(entries);
  return collected;
}

function sameEntries(previous: Entries, next: Entries) {
  return previous.length === next.length && previous.every((entry, index) => entry === next[index]);
}
