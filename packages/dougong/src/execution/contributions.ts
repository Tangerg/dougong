import { computed, signal, type Readable } from '@dougongjs/reactive';
import { DougongError } from '../errors.js';
import { register, type LifetimeContext } from '../lifetime/lifetime.js';
import type { Contribution, ContributionEntry, ContributionView } from '../plugin/context.js';
import type { Instance, Instances } from './instance.js';

export interface Publication {
  readonly owner: LifetimeContext;
  entry: ContributionEntry<unknown>;
}

// One extension point. Each Instance keeps what it contributes, and the view shows it all in
// declaration order.
export class Contributions {
  readonly view: ContributionView<unknown>;
  readonly #point: string;
  readonly #available: Readable<Instances>;
  readonly #setChange: (change: object) => void;

  constructor(point: string, available: Readable<Instances>) {
    this.#point = point;
    this.#available = available;
    const [change, setChange] = signal({});
    this.#setChange = setChange;
    const entries = computed(() => {
      change.get();
      const current: ContributionEntry<unknown>[] = [];
      for (const { contributions } of available.get().values())
        for (const { entry } of contributions.get(point)?.values() ?? []) current.push(entry);
      return Object.freeze(current);
    }, sameEntries);
    this.view = Object.freeze({
      ...entries,
      use: ({ installation, key }, callback) => {
        const instance = available.get().get(installation);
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
  }

  add(
    instance: Instance,
    key: string,
    value: unknown,
    owner: LifetimeContext,
  ): Contribution<unknown> {
    const { id: installation, contributions } = instance;
    const publications = contributions.get(this.#point) ?? new Map<string, Publication>();
    if (publications.has(key))
      throw new TypeError(`'${installation}' already contributes '${key}' to '${this.#point}'`);
    const describe = (current: unknown) => Object.freeze({ installation, key, value: current });
    const publication: Publication = { owner, entry: describe(value) };
    // The commit shows what an Instance contributes before it is available.
    const changed = () => {
      if (this.#available.get().get(installation) === instance) this.#setChange({});
    };
    const remove = register(owner, () => {
      contributions.set(this.#point, publications);
      publications.set(key, publication);
      return () => {
        // The key may name a later contribution by now.
        if (publications.get(key) !== publication) return;
        publications.delete(key);
        changed();
      };
    });
    // Only now, because a listener can already close the owner.
    changed();
    return {
      remove,
      update: (next) => {
        publication.entry = describe(next);
        changed();
      },
    };
  }
}

function sameEntries(
  previous: readonly ContributionEntry<unknown>[],
  next: readonly ContributionEntry<unknown>[],
) {
  return previous.length === next.length && previous.every((entry, index) => entry === next[index]);
}
