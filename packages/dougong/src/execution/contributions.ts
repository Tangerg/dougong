import { computed, signal } from '@dougongjs/reactive';
import { DougongError } from '../errors.js';
import { register, type LifetimeContext } from '../lifetime/lifetime.js';
import type { Contribution, ContributionEntry, ContributionView } from '../plugin/context.js';
import type { Instance, Roster } from './instance.js';

interface Publication {
  readonly instance: Instance;
  readonly owner: LifetimeContext;
  entry: ContributionEntry<unknown>;
}

// What has been contributed to one extension point.
export class Contributions {
  readonly view: ContributionView<unknown>;
  readonly #point: string;
  readonly #roster: Roster;
  readonly #setChange: (change: object) => void;
  readonly #publications = new Map<string, Publication>();

  constructor(point: string, roster: Roster) {
    this.#point = point;
    this.#roster = roster;
    const [change, setChange] = signal({});
    this.#setChange = setChange;
    const entries = computed(() => {
      change.get();
      return Object.freeze(roster.arrange(this.#publications.values()).map(({ entry }) => entry));
    }, sameEntries);
    this.view = Object.freeze({
      ...entries,
      use: ({ installation, key }, callback) => {
        const publication = this.#publications.get(nameOf(installation, key));
        if (!publication || !roster.isAvailable(publication.instance))
          throw new DougongError(
            'CONTRIBUTION_UNAVAILABLE',
            `'${installation}' does not contribute '${key}' to '${point}'`,
            { details: { contract: point, installations: [installation] } },
          );
        const { instance, owner, entry } = publication;
        return instance.borrow(owner, () => callback(entry.value));
      },
    } satisfies ContributionView<unknown>);
  }

  add(
    instance: Instance,
    key: string,
    value: unknown,
    owner: LifetimeContext,
  ): Contribution<unknown> {
    const name = nameOf(instance.id, key);
    if (this.#publications.has(name))
      throw new TypeError(`'${instance.id}' already contributes '${key}' to '${this.#point}'`);
    const describe = (current: unknown) =>
      Object.freeze({ installation: instance.id, key, value: current });
    const publication: Publication = { instance, owner, entry: describe(value) };
    // The commit shows what an Instance contributes before it is available.
    const changed = () => {
      if (this.#roster.isAvailable(instance)) this.#setChange({});
    };
    const remove = register(owner, () => {
      this.#publications.set(name, publication);
      return () => {
        // The key may name a later contribution by now.
        if (this.#publications.get(name) !== publication) return;
        this.#publications.delete(name);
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

// A Map can only compare the pair as text. JSON keeps two different pairs from becoming equal.
function nameOf(installation: string, key: string) {
  return JSON.stringify([installation, key]);
}

function sameEntries(
  previous: readonly ContributionEntry<unknown>[],
  next: readonly ContributionEntry<unknown>[],
) {
  return previous.length === next.length && previous.every((entry, index) => entry === next[index]);
}
