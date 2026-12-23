import { stableList } from '../primitives/stable-list.js';
import { walkDependencies } from '../primitives/walk-dependencies.js';
import { DougongError } from '../errors/dougong-error.js';
import type { CapturedPlugin, PluginContractDescriptor } from './plugin.js';
import type {
  InstallationRecord,
  PluginSource,
  ResolvedInstallationDeclaration,
} from './installation.js';

export interface InstallationSet {
  readonly graph: InstallationGraph;
  readonly declarations: InstallationValues<ResolvedInstallationDeclaration>;
}

type Edits = ReadonlyMap<InstallationRecord, PluginSource | null>;

export type BindingReport = { readonly installation: string; readonly contract: string } & (
  | { readonly optional: false; readonly provider: string }
  | { readonly optional: true; readonly provider: string | undefined }
);

// Competing Plans can order the same record differently, so each graph owns its ranks.
interface InstallationNode {
  readonly record: InstallationRecord;
  readonly providers: InstallationNode[];
  readonly dependents: InstallationNode[];
  bindings: readonly BindingReport[];
  rank: number;
}

type ServiceRequirements = CapturedPlugin['serviceRequirements'];
type Nodes = ReadonlyMap<InstallationRecord, InstallationNode>;

export type InstallationValues<Value> = Pick<
  InstallationTable<Value>,
  'get' | 'copyFor' | 'forEach'
>;

// Declarations and Instances share their graph's ranks. A draft owns its rows, so
// competing Plans and a failed preparation cannot write into a committed version.
export class InstallationTable<Value> {
  readonly #nodes: Nodes;
  #values: Value[] = [];

  constructor(nodes: Nodes) {
    this.#nodes = nodes;
  }

  // Visits declaration order, which readers see. Ranks only decide where a value is stored.
  forEach(visit: (value: Value, record: InstallationRecord) => void) {
    for (const { record, rank } of this.#nodes.values()) visit(this.#values[rank]!, record);
  }

  get(record: InstallationRecord) {
    const node = this.#nodes.get(record);
    return node && this.#values[node.rank];
  }

  set(record: InstallationRecord, value: Value) {
    this.#values[this.#nodes.get(record)!.rank] = value;
  }

  copyFor(graph: InstallationGraph) {
    const next = graph.table<Value>();
    if (next.#nodes === this.#nodes) next.#values = this.#values.slice();
    else {
      for (const { record, rank } of this.#nodes.values()) {
        const target = next.#nodes.get(record);
        if (target) next.#values[target.rank] = this.#values[rank]!;
      }
    }
    return next;
  }
}

const noBindings: readonly BindingReport[] = Object.freeze([]);

// Only membership and Plugin contracts determine bindings. Configuration and origin belong
// to the declaration version and can change without rebuilding this graph.
export class InstallationGraph {
  readonly byId: ReadonlyMap<string, InstallationRecord>;
  // Declaration order, except that every provider comes before its consumers.
  readonly order: ReadonlyArray<InstallationRecord>;
  readonly bindings: readonly BindingReport[];
  readonly #nodes: Nodes;
  readonly #providers: ReadonlyMap<string, InstallationNode>;

  static rebind(current: InstallationSet, edits: Edits) {
    for (const [record, edit] of edits) {
      const previous = current.declarations.get(record);
      if (previous?.plugin.bindingKey !== edit?.plugin.bindingKey)
        return new InstallationGraph({ current, edits });
    }
    return current.graph;
  }

  constructor(change?: { readonly current: InstallationSet; readonly edits: Edits }) {
    const byId = new Map<string, InstallationRecord>();
    const nodes = new Map<InstallationRecord, InstallationNode>();
    const providers = new Map<string, InstallationNode>();
    const consumers: Array<readonly [InstallationNode, ServiceRequirements]> = [];
    const add = (record: InstallationRecord, { plugin }: PluginSource) => {
      const node = { record, providers: [], dependents: [], bindings: noBindings, rank: 0 };
      byId.set(record.id, record);
      nodes.set(record, node);
      registerServices(node, plugin.contracts, providers);
      if (plugin.serviceRequirements.length) consumers.push([node, plugin.serviceRequirements]);
    };
    if (change) {
      const { current, edits } = change;
      // Replacements keep their position. New identities follow the surviving declarations.
      current.declarations.forEach((declaration, record) => {
        const edit = edits.get(record);
        if (edit !== null) add(record, edit ?? declaration);
      });
      for (const [record, edit] of edits) {
        if (edit && !current.graph.has(record)) add(record, edit);
      }
    }
    const previous = change?.current.graph;
    for (const [node, requirements] of consumers) {
      const before = (previous && previous.#nodes.get(node.record)?.bindings) ?? noBindings;
      node.bindings = bindRequirements(node, requirements, providers, before);
    }
    const sorted = sortProvidersFirst(nodes.values());
    this.byId = byId;
    this.order = Object.freeze(sorted.map(({ record }) => record));
    this.bindings = stableList(
      previous?.bindings,
      sorted.flatMap(({ bindings }) => bindings),
    );
    this.#nodes = nodes;
    this.#providers = providers;
  }

  table<Value>() {
    return new InstallationTable<Value>(this.#nodes);
  }

  has(installation: InstallationRecord) {
    return this.#nodes.has(installation);
  }

  providerOf(contract: string) {
    return this.#providers.get(contract)?.record;
  }

  providersOf(installation: InstallationRecord) {
    return this.#nodes.get(installation)!.providers.map(({ record }) => record);
  }

  // The members of this graph among the given records, in graph order.
  sort(installations: Iterable<InstallationRecord>): ReadonlyArray<InstallationRecord> {
    const members: InstallationNode[] = [];
    for (const record of installations) {
      const node = this.#nodes.get(record);
      if (node) members.push(node);
    }
    return members.sort((left, right) => left.rank - right.rank).map(({ record }) => record);
  }

  // Replacing a Service affects both the consumers it had and the consumers it gains.
  affectedByTransitionTo(next: InstallationGraph, changed: Iterable<InstallationRecord>) {
    const affected = new Set(changed);
    const graphs = next === this ? [this] : [this, next];
    for (const record of affected)
      for (const graph of graphs)
        for (const dependent of graph.#nodes.get(record)?.dependents ?? [])
          affected.add(dependent.record);
    return affected;
  }
}

function registerServices(
  node: InstallationNode,
  { provides }: PluginContractDescriptor,
  providers: Map<string, InstallationNode>,
) {
  for (const { id } of provides) {
    const previous = providers.get(id)?.record;
    if (previous) {
      const installation = node.record;
      throw new DougongError(
        'SERVICE_CONFLICT',
        `Service '${id}' is provided by both '${previous.id}' and '${installation.id}'`,
        {
          details: {
            outcome: 'rejected',
            contract: id,
            affectedInstallations: [previous.id, installation.id],
          },
        },
      );
    }
    providers.set(id, node);
  }
}

function bindRequirements(
  node: InstallationNode,
  requirements: ServiceRequirements,
  providers: ReadonlyMap<string, InstallationNode>,
  before: readonly BindingReport[],
) {
  const installation = node.record.id;
  return requirements.map(({ id: contract, optional }): BindingReport => {
    const provider = providers.get(contract);
    if (provider) {
      // A consumer can take several Services from one provider.
      if (!node.providers.includes(provider)) {
        node.providers.push(provider);
        provider.dependents.push(node);
      }
    } else if (!optional) {
      throw new DougongError(
        'SERVICE_MISSING',
        `Installation '${installation}' requires missing Service '${contract}'`,
        { details: { outcome: 'rejected', installation, contract } },
      );
    }
    const id = provider?.record.id;
    const prior = before.find((row) => row.contract === contract);
    if (prior?.optional === optional && prior.provider === id) return prior;
    return Object.freeze(
      optional
        ? { installation, contract, optional: true, provider: id }
        : { installation, contract, optional: false, provider: id! },
    );
  });
}

function sortProvidersFirst(nodes: Iterable<InstallationNode>) {
  const sorted: InstallationNode[] = [];
  walkDependencies(nodes, (node) => node.providers, {
    leave(node) {
      node.rank = sorted.push(node) - 1;
    },
    cycle(consumers) {
      const path = consumers.map(({ record }) => record.id).reverse();
      throw new DougongError(
        'SERVICE_CYCLE',
        `Installation dependency cycle: ${path.join(' -> ')}`,
        { details: { outcome: 'rejected', dependencyPath: path } },
      );
    },
  });
  return sorted;
}
