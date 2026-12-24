import { DougongError } from '../errors.js';
import type { Declarations } from './edits.js';

export interface Binding {
  readonly installation: string;
  readonly contract: string;
  /** Undefined for an optional Service that nothing provides. */
  readonly provider: string | undefined;
}

type ProvidedBinding = Binding & { readonly provider: string };

export class Graph {
  readonly startOrder: readonly string[];
  readonly bindings: readonly Binding[];
  readonly #providerOf = new Map<string, string>();
  readonly #byConsumer: ReadonlyMap<string, readonly ProvidedBinding[]>;
  readonly #byProvider: ReadonlyMap<string, readonly ProvidedBinding[]>;

  constructor(declarations: Declarations) {
    for (const [id, { plugin }] of declarations)
      for (const { id: contract } of Object.values(plugin.provides)) {
        const other = this.#providerOf.get(contract);
        if (other !== undefined)
          throw new DougongError(
            'SERVICE_CONFLICT',
            `Service '${contract}' is provided by both '${other}' and '${id}'`,
            { details: { contract, installations: [other, id] } },
          );
        this.#providerOf.set(contract, id);
      }
    this.bindings = Object.freeze(this.#bind(declarations));
    const provided = this.bindings.filter(isProvided);
    this.#byConsumer = Map.groupBy(provided, ({ installation }) => installation);
    this.#byProvider = Map.groupBy(provided, ({ provider }) => provider);
    this.startOrder = this.#sort([...declarations.keys()]);
  }

  providerOf(contract: string): string | undefined {
    return this.#providerOf.get(contract);
  }

  providedTo(installation: string): readonly ProvidedBinding[] {
    return this.#byConsumer.get(installation) ?? [];
  }

  consumersOf(installation: string): readonly string[] {
    return (this.#byProvider.get(installation) ?? []).map((binding) => binding.installation);
  }

  #bind(declarations: Declarations) {
    const bindings: Binding[] = [];
    for (const [id, { plugin }] of declarations)
      for (const { kind, id: contract } of Object.values(plugin.requires)) {
        if (kind === 'extensionPoint') continue;
        const provider = this.#providerOf.get(contract);
        if (provider === undefined && kind === 'service')
          throw new DougongError(
            'SERVICE_MISSING',
            `'${id}' requires Service '${contract}', which nothing provides`,
            { details: { contract, installations: [id] } },
          );
        bindings.push(Object.freeze({ installation: id, contract, provider }));
      }
    return bindings;
  }

  #sort(installations: readonly string[]) {
    const unsortedProviders = new Map(
      installations.map((id) => [id, new Set(this.providedTo(id).map(({ provider }) => provider))]),
    );
    const sorted = installations.filter((id) => !unsortedProviders.get(id)!.size);
    for (const provider of sorted)
      for (const consumer of this.consumersOf(provider)) {
        const remaining = unsortedProviders.get(consumer)!;
        if (remaining.delete(provider) && !remaining.size) sorted.push(consumer);
      }
    const blocked = installations.find((id) => unsortedProviders.get(id)!.size);
    if (blocked !== undefined) throw cyclic(findCycle(blocked, unsortedProviders));
    return sorted;
  }
}

function findCycle(start: string, providers: ReadonlyMap<string, ReadonlySet<string>>) {
  const path: string[] = [];
  let id = start;
  while (!path.includes(id)) {
    path.push(id);
    const [provider] = providers.get(id)!;
    id = provider!;
  }
  return [...path.slice(path.indexOf(id)), id];
}

function isProvided(binding: Binding): binding is ProvidedBinding {
  return binding.provider !== undefined;
}

function cyclic(installations: readonly string[]) {
  return new DougongError(
    'SERVICE_CYCLE',
    `Installations depend on each other: ${installations.join(' -> ')}`,
    { details: { installations } },
  );
}
