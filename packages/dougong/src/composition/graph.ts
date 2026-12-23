import { DougongError } from '../errors.js';
import type { Declarations } from './edits.js';

// One required Service of an Installation. Only an optional one can be without a provider.
export interface Binding {
  readonly installation: string;
  readonly contract: string;
  readonly provider: string | undefined;
}

type ProvidedBinding = Binding & { readonly provider: string };

// Who provides each Service to whom. Follows from the declarations and never changes.
export class Graph {
  // Declaration order, except that providers come before their consumers.
  readonly order: readonly string[];
  readonly bindings: readonly Binding[];
  readonly #providerOf = new Map<string, string>();
  readonly #byConsumer: ReadonlyMap<string, readonly ProvidedBinding[]>;
  readonly #byProvider: ReadonlyMap<string, readonly ProvidedBinding[]>;

  constructor(declarations: Declarations) {
    for (const [id, { plugin }] of declarations)
      for (const { id: contract } of plugin.provides) {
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
    this.order = this.#sort(declarations.keys());
  }

  providerOf(contract: string): string | undefined {
    return this.#providerOf.get(contract);
  }

  // The Services that an Installation gets. An optional one without a provider is not among them.
  providedTo(installation: string): readonly ProvidedBinding[] {
    return this.#byConsumer.get(installation) ?? [];
  }

  consumersOf(installation: string): readonly string[] {
    return (this.#byProvider.get(installation) ?? []).map((binding) => binding.installation);
  }

  #bind(declarations: Declarations) {
    const bindings: Binding[] = [];
    for (const [id, { plugin }] of declarations)
      for (const { kind, id: contract } of plugin.requires) {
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

  // Goes from each Installation to its providers first. The Installations still to visit are a list
  // instead of nested calls, so a long chain of dependencies cannot exhaust the call stack.
  #sort(installations: Iterable<string>) {
    const sorted = new Set<string>();
    // From the first Installation to the current one, each needs the next.
    const path = new Set<string>();
    const remaining = [...installations].reverse();
    while (remaining.length) {
      const id = remaining.at(-1)!;
      if (sorted.has(id) || path.has(id)) {
        // All of its providers have been visited.
        path.delete(id);
        sorted.add(id);
        remaining.pop();
        continue;
      }
      path.add(id);
      for (const { provider } of this.providedTo(id).toReversed()) {
        if (path.has(provider)) throw cyclic([...path], provider);
        remaining.push(provider);
      }
    }
    return [...sorted];
  }
}

function isProvided(binding: Binding): binding is ProvidedBinding {
  return binding.provider !== undefined;
}

function cyclic(path: readonly string[], repeated: string) {
  const installations = [...path.slice(path.indexOf(repeated)), repeated];
  return new DougongError(
    'SERVICE_CYCLE',
    `Installations depend on each other: ${installations.join(' -> ')}`,
    { details: { installations } },
  );
}
