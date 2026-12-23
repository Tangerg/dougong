import { DougongError } from '../errors.js';
import type { Declarations } from './edits.js';

// One required Service of an Installation. Only an optional one can be without a provider.
export interface Binding {
  readonly installation: string;
  readonly contract: string;
  readonly provider: string | undefined;
}

// Who provides each Service to whom. Follows from the declarations and never changes.
export class Graph {
  // Declaration order, except that providers come before their consumers.
  readonly order: readonly string[];
  readonly bindings: readonly Binding[];
  readonly #positions = new Map<string, number>();
  readonly #providerOf = new Map<string, string>();
  readonly #providersOf = new Map<string, Set<string>>();
  readonly #consumersOf = new Map<string, Set<string>>();

  constructor(declarations: Declarations) {
    for (const [id, { plugin }] of declarations) {
      this.#positions.set(id, this.#positions.size);
      this.#providersOf.set(id, new Set());
      this.#consumersOf.set(id, new Set());
      for (const { id: contract } of Object.values(plugin.provides ?? {})) {
        const other = this.#providerOf.get(contract);
        if (other !== undefined)
          throw new DougongError(
            'SERVICE_CONFLICT',
            `Service '${contract}' is provided by both '${other}' and '${id}'`,
            { details: { contract, installations: [other, id] } },
          );
        this.#providerOf.set(contract, id);
      }
    }
    this.bindings = Object.freeze(this.#bind(declarations));
    this.order = this.#sort(declarations.keys());
  }

  // The place of an Installation in declaration order.
  positionOf(installation: string): number {
    return this.#positions.get(installation)!;
  }

  providerOf(contract: string): string | undefined {
    return this.#providerOf.get(contract);
  }

  providersOf(installation: string): Iterable<string> {
    return this.#providersOf.get(installation)!;
  }

  // Also answers for an Installation that only another graph contains.
  consumersOf(installation: string): Iterable<string> {
    return this.#consumersOf.get(installation) ?? [];
  }

  #bind(declarations: Declarations) {
    const bindings: Binding[] = [];
    for (const [id, { plugin }] of declarations)
      for (const { kind, id: contract } of Object.values(plugin.requires ?? {})) {
        if (kind === 'extensionPoint') continue;
        const provider = this.#providerOf.get(contract);
        if (provider !== undefined) {
          this.#providersOf.get(id)!.add(provider);
          this.#consumersOf.get(provider)!.add(id);
        } else if (kind === 'service')
          throw new DougongError(
            'SERVICE_MISSING',
            `'${id}' requires Service '${contract}', which nothing provides`,
            { details: { contract, installations: [id] } },
          );
        bindings.push(Object.freeze({ installation: id, contract, provider }));
      }
    return bindings;
  }

  #sort(installations: Iterable<string>) {
    const sorted = new Set<string>();
    const path = new Set<string>();
    const visit = (id: string) => {
      if (sorted.has(id)) return;
      if (path.has(id)) {
        const visited = [...path];
        const cycle = [...visited.slice(visited.indexOf(id)), id];
        throw new DougongError(
          'SERVICE_CYCLE',
          `Installations depend on each other: ${cycle.join(' -> ')}`,
          { details: { installations: cycle } },
        );
      }
      path.add(id);
      for (const provider of this.providersOf(id)) visit(provider);
      path.delete(id);
      sorted.add(id);
    };
    for (const id of installations) visit(id);
    return [...sorted];
  }
}
