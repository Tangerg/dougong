import { walkDependencies } from '../primitives/walk-dependencies.js';
import { DougongError } from '../errors/dougong-error.js';
import type { Group } from './declarations.js';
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

// Names in the setup context belong to the edited declaration. Only Services bind Installations.
function sameBindings(before: CapturedPlugin, after: CapturedPlugin) {
  if (before === after) return true;
  const previous = before.contracts.provides;
  const next = after.contracts.provides;
  return (
    previous.length === next.length
    && before.serviceRequirements.length === after.serviceRequirements.length
    && previous.every(({ id }, index) => id === next[index]!.id)
    && before.serviceRequirements.every(({ id, optional }, index) => {
      const requirement = after.serviceRequirements[index]!;
      return id === requirement.id && optional === requirement.optional;
    })
  );
}

export type BindingReport = { readonly installation: string; readonly contract: string } & (
  | { readonly optional: false; readonly provider: string }
  | { readonly optional: true; readonly provider: string | undefined }
);

export type InstallationLayers = ReadonlyArray<ReadonlyArray<InstallationRecord>>;

// A record can occupy different positions in competing Plans. The graph owns both orders.
interface InstallationNode {
  readonly record: InstallationRecord;
  readonly position: number;
  bindings: readonly BindingReport[];
  depth: number;
  dependents: Set<InstallationNode> | undefined;
}

interface Consumer {
  readonly node: InstallationNode;
  readonly requirements: CapturedPlugin['serviceRequirements'];
}

type Nodes = ReadonlyMap<InstallationRecord, InstallationNode>;

export type InstallationValues<Value> = Pick<
  InstallationTable<Value>,
  'get' | 'copyFor' | 'forEach'
>;

// Declarations and Instances share their graph's index. A draft owns its rows, so
// competing Plans and a failed preparation cannot write into a committed version.
export class InstallationTable<Value> {
  readonly #nodes: Nodes;
  #values: Value[] = [];

  constructor(nodes: Nodes) {
    this.#nodes = nodes;
  }

  forEach(visit: (value: Value, record: InstallationRecord) => void) {
    for (const { record, position } of this.#nodes.values()) visit(this.#values[position]!, record);
  }

  get(record: InstallationRecord) {
    const node = this.#nodes.get(record);
    return node && this.#values[node.position];
  }

  set(record: InstallationRecord, value: Value) {
    this.#values[this.#nodes.get(record)!.position] = value;
  }

  copyFor(graph: InstallationGraph) {
    const next = graph.table<Value>();
    if (next.#nodes === this.#nodes) next.#values = this.#values.slice();
    else {
      for (const { record, position } of this.#nodes.values()) {
        const target = next.#nodes.get(record);
        if (target) next.#values[target.position] = this.#values[position]!;
      }
    }
    return next;
  }
}

// Only membership and Plugin contracts determine bindings. Configuration and origin belong
// to the declaration version and can change without rebuilding this graph.
export class InstallationGraph {
  readonly #groupsWithMembers = new Set<Group>();
  readonly byId: ReadonlyMap<string, InstallationRecord>;
  readonly order: ReadonlyArray<InstallationRecord>;
  readonly layers: InstallationLayers;
  readonly #providers: ReadonlyMap<string, InstallationNode>;
  readonly #nodes: Nodes;
  readonly bindings: readonly BindingReport[];

  static rebind(current: InstallationSet, edits: Edits) {
    for (const [record, edit] of edits) {
      const previous = current.declarations.get(record);
      if (!previous || !edit || !sameBindings(previous.plugin, edit.plugin))
        return new InstallationGraph({ current, edits });
    }
    return current.graph;
  }

  constructor(change?: { current: InstallationSet; edits: Edits }) {
    const providers = new Map<string, InstallationNode>();
    const nodes = new Map<InstallationRecord, InstallationNode>();
    const byId = new Map<string, InstallationRecord>();
    const consumers: Consumer[] = [];
    const add = (record: InstallationRecord, { plugin }: PluginSource) => {
      byId.set(record.id, record);
      const node: InstallationNode = {
        record,
        position: nodes.size,
        bindings: noBindings,
        depth: 0,
        dependents: undefined,
      };
      registerServices(node, plugin.contracts, providers);
      nodes.set(record, node);
      if (record.group) this.#groupsWithMembers.add(record.group);
      if (plugin.serviceRequirements.length)
        consumers.push({ node, requirements: plugin.serviceRequirements });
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
    bindRequirements(consumers, providers, previous && previous.#nodes);
    this.#nodes = nodes;
    this.byId = byId;
    const layers = groupLayers(nodes.values());
    this.layers = Object.freeze(layers.map((layer) => Object.freeze(recordsIn(layer))));
    this.order = Object.freeze(this.layers.flat());
    this.#providers = providers;
    this.bindings = consumers.length ? orderedBindings(layers, previous?.bindings) : noBindings;
  }

  table<Value>() {
    return new InstallationTable<Value>(this.#nodes);
  }

  has(installation: InstallationRecord) {
    return this.#nodes.has(installation);
  }

  *membersOf(groups: ReadonlySet<Group>) {
    if (!Array.from(groups).some((group) => this.#groupsWithMembers.has(group))) return;
    // A nonempty removal rebuilds the graph and must report members in declaration order.
    for (const record of this.byId.values()) {
      if (record.group && groups.has(record.group)) yield record;
    }
  }

  // Host snapshots list Installations in committed declaration order.
  positionOf(installation: InstallationRecord): number {
    return this.#nodes.get(installation)!.position;
  }

  providerOf(contract: string) {
    return this.#providers.get(contract)?.record;
  }

  layersFor(affected: ReadonlySet<InstallationRecord>): InstallationLayers {
    const selected: InstallationNode[] = [];
    for (const record of affected) {
      const node = this.#nodes.get(record);
      if (node) selected.push(node);
    }
    return groupLayers(selected.sort((a, b) => a.position - b.position)).map(recordsIn);
  }

  // Use both graphs because replacing a Service affects both its old consumers and its new consumers.
  affectedByTransitionTo(other: InstallationGraph, changed: Iterable<InstallationRecord>) {
    const previous = new Set(changed);
    const next = other === this ? undefined : new Set(previous);
    this.#includeDependents(previous);
    if (next) {
      other.#includeDependents(next);
      for (const record of next) previous.add(record);
    }
    return previous;
  }

  #includeDependents(affected: Set<InstallationRecord>) {
    for (const record of affected) {
      for (const dependent of this.#nodes.get(record)?.dependents ?? [])
        affected.add(dependent.record);
    }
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

const noBindings: readonly BindingReport[] = Object.freeze([]);

function bindRequirements(
  consumers: readonly Consumer[],
  providers: ReadonlyMap<string, InstallationNode>,
  previous: Nodes | undefined,
) {
  const boundProviders: InstallationNode[] = [];
  for (const { node, requirements } of consumers) {
    const installation = node.record.id;
    const before = previous?.get(node.record)?.bindings ?? noBindings;
    let byContract: Map<string, BindingReport> | undefined;
    node.bindings = requirements.map(({ id: contract, optional }, index) => {
      const provider = providers.get(contract);
      if (provider) {
        if (!provider.dependents) {
          provider.dependents = new Set();
          boundProviders.push(provider);
        }
        provider.dependents.add(node);
      } else if (!optional) {
        throw new DougongError(
          'SERVICE_MISSING',
          `Installation '${installation}' requires missing Service '${contract}'`,
          { details: { outcome: 'rejected', installation, contract } },
        );
      }
      // Most declarations keep their order. Index a consumer only when its Services move.
      let prior = before[index];
      if (before.length && prior?.contract !== contract) {
        byContract ??= new Map(before.map((row) => [row.contract, row]));
        prior = byContract.get(contract);
      }
      const id = provider?.record.id;
      if (prior?.optional === optional && prior.provider === id) return prior;
      return Object.freeze(
        optional
          ? { installation, contract, optional: true, provider: id }
          : { installation, contract, optional: false, provider: id! },
      );
    });
  }
  assignDepths(boundProviders);
}

function orderedBindings(
  layers: readonly (readonly InstallationNode[])[],
  before: readonly BindingReport[] = noBindings,
) {
  let bindings: BindingReport[] | undefined;
  let index = 0;
  for (const layer of layers) {
    for (const node of layer) {
      for (const binding of node.bindings) {
        if (binding !== before[index]) bindings ??= before.slice(0, index);
        bindings?.push(binding);
        index++;
      }
    }
  }
  if (!bindings && before.length === index) return before;
  return Object.freeze(bindings ?? before.slice(0, index));
}

function assignDepths(providers: Iterable<InstallationNode>) {
  const order: InstallationNode[] = [];
  walkDependencies(providers, (node) => node.dependents ?? [], {
    leave(node) {
      if (node.dependents) order.push(node);
    },
    cycle(pathNodes) {
      const path = pathNodes.map(({ record }) => record.id);
      throw new DougongError(
        'SERVICE_CYCLE',
        `Installation dependency cycle: ${path.join(' -> ')}`,
        {
          details: { outcome: 'rejected', dependencyPath: path },
        },
      );
    },
  });
  // Reverse postorder visits every provider before any of its consumers.
  for (const node of order.reverse()) {
    for (const dependent of node.dependents!)
      dependent.depth = Math.max(dependent.depth, node.depth + 1);
  }
}

// Preserve declaration order within each depth. A local change can skip whole layers.
function groupLayers(nodes: Iterable<InstallationNode>) {
  const layers = Map.groupBy(nodes, (node) => node.depth);
  return Array.from(layers)
    .sort(([left], [right]) => left - right)
    .map(([, layer]) => layer);
}

function recordsIn(layer: readonly InstallationNode[]) {
  return layer.map((node) => node.record);
}
