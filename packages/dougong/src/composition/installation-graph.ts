import { walkDependencies } from "../primitives/walk-dependencies.js";
import { DougongError } from "../errors/dougong-error.js";
import type { Group } from "./declarations.js";
import type { PluginContractDescriptor } from "./plugin.js";
import type {
  InstallationRecord,
  PluginSource,
  ResolvedInstallationDeclaration,
} from "./installation.js";

export interface InstallationSet {
  readonly graph: InstallationGraph;
  readonly declarations: InstallationValues<ResolvedInstallationDeclaration>;
}

type Sources = ReadonlyMap<InstallationRecord, PluginSource>;

// Setup maps provision aliases to IDs. Only requirement aliases enter the binding graph.
function sameBindings(before: PluginContractDescriptor, after: PluginContractDescriptor) {
  if (before === after) return true;
  return (
    before.provides.length === after.provides.length &&
    before.requires.length === after.requires.length &&
    before.provides.every(({ id }, index) => id === after.provides[index]!.id) &&
    before.requires.every((requirement, index) => {
      const next = after.requires[index]!;
      return (
        requirement.alias === next.alias &&
        requirement.kind === next.kind &&
        requirement.id === next.id &&
        requirement.optional === next.optional
      );
    })
  );
}

type ServiceBinding<Provider> = { readonly contract: string } & (
  | { readonly optional: false; readonly provider: Provider }
  | { readonly optional: true; readonly provider: Provider | undefined }
);

type DependencyBinding = { readonly alias: string } & (
  { readonly point: string } | ServiceBinding<InstallationRecord>
);

const noDependencies: readonly DependencyBinding[] = Object.freeze([]);

export type BindingReport = { readonly installation: string } & ServiceBinding<string>;

export type InstallationLayers = ReadonlyArray<ReadonlyArray<InstallationRecord>>;

// A record can occupy different positions in competing Plans. The graph owns both orders.
interface InstallationNode {
  readonly record: InstallationRecord;
  readonly position: number;
  dependencies: readonly DependencyBinding[];
  depth: number;
  dependents: Set<InstallationNode> | undefined;
}

type Nodes = ReadonlyMap<InstallationRecord, InstallationNode>;

export type InstallationValues<Value> = Pick<
  InstallationTable<Value>,
  "get" | "copyFor" | typeof Symbol.iterator
>;

// Declarations and Instances share their graph's index. A draft owns its rows, so
// competing Plans and a failed preparation cannot write into a committed version.
export class InstallationTable<Value> {
  readonly #nodes: Nodes;
  #values: Value[] = [];

  constructor(nodes: Nodes) {
    this.#nodes = nodes;
  }

  *[Symbol.iterator](): IterableIterator<[InstallationRecord, Value]> {
    for (const { record, position } of this.#nodes.values())
      yield [record, this.#values[position]!];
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
  readonly providers: ReadonlyMap<string, InstallationRecord>;
  readonly #nodes: Nodes;
  #bindingReport: ReadonlyArray<BindingReport> | undefined;

  static rebind(
    { graph, declarations }: InstallationSet,
    edits: ReadonlyMap<InstallationRecord, PluginSource | null>,
  ) {
    let sources: Map<InstallationRecord, PluginSource> | undefined;
    for (const [record, edit] of edits) {
      const previous = declarations.get(record);
      if (previous && edit && sameBindings(previous.plugin.contracts, edit.plugin.contracts))
        continue;
      sources ??= new Map(declarations);
      if (edit) sources.set(record, edit);
      else sources.delete(record);
    }
    return sources ? new InstallationGraph(sources) : graph;
  }

  constructor(sources: Sources) {
    const providers = new Map<string, InstallationRecord>();
    const nodes = new Map<InstallationRecord, InstallationNode>();
    const byId = new Map<string, InstallationRecord>();
    for (const [record, { plugin }] of sources) {
      registerServices(record, plugin.contracts, providers);
      byId.set(record.id, record);
      nodes.set(record, {
        record,
        position: nodes.size,
        dependencies: noDependencies,
        depth: 0,
        dependents: undefined,
      });
      if (record.group) this.#groupsWithMembers.add(record.group);
    }
    const consumers = bindRequirements(sources, providers, nodes);
    assignDepths(consumers, nodes);
    this.#nodes = nodes;
    this.byId = byId;
    this.layers = Object.freeze(groupLayers(nodes.values()).map((layer) => Object.freeze(layer)));
    this.order = Object.freeze(this.layers.flat());
    this.providers = providers;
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

  dependenciesFor(installation: InstallationRecord): ReadonlyArray<DependencyBinding> {
    return this.#nodes.get(installation)!.dependencies;
  }

  layersFor(affected: ReadonlySet<InstallationRecord>): InstallationLayers {
    const selected: InstallationNode[] = [];
    for (const record of affected) {
      const node = this.#nodes.get(record);
      if (node) selected.push(node);
    }
    return groupLayers(selected.sort((a, b) => a.position - b.position));
  }

  get bindings(): ReadonlyArray<BindingReport> {
    if (this.#bindingReport) return this.#bindingReport;
    const report: BindingReport[] = [];
    for (const record of this.order) {
      for (const binding of this.dependenciesFor(record)) {
        if ("point" in binding) continue;
        const installation = record.id;
        const { contract, provider, optional } = binding;
        report.push(
          Object.freeze(
            optional
              ? { installation, contract, optional: true, provider: provider?.id }
              : { installation, contract, optional: false, provider: provider.id },
          ),
        );
      }
    }
    this.#bindingReport = Object.freeze(report);
    return this.#bindingReport;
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
  installation: InstallationRecord,
  { provides }: PluginContractDescriptor,
  providers: Map<string, InstallationRecord>,
) {
  for (const { id } of provides) {
    const previous = providers.get(id);
    if (previous) {
      throw new DougongError(
        "SERVICE_CONFLICT",
        `Service '${id}' is provided by both '${previous.id}' and '${installation.id}'`,
        {
          details: {
            outcome: "rejected",
            contract: id,
            affectedInstallations: [previous.id, installation.id],
          },
        },
      );
    }
    providers.set(id, installation);
  }
}

function bindRequirements(
  sources: Sources,
  providers: ReadonlyMap<string, InstallationRecord>,
  nodes: Nodes,
) {
  const consumers: InstallationNode[] = [];
  for (const [installation, { plugin }] of sources) {
    const { requires } = plugin.contracts;
    if (!requires.length) continue;
    const node = nodes.get(installation)!;
    consumers.push(node);
    node.dependencies = requires.map((requirement): DependencyBinding => {
      const { alias, id: contract } = requirement;
      if (requirement.kind === "extensionPoint") return { alias, point: contract };

      const provider = providers.get(contract);
      if (provider) (nodes.get(provider)!.dependents ??= new Set()).add(node);
      if (requirement.optional) return { alias, contract, optional: true, provider };
      if (!provider) {
        throw new DougongError(
          "SERVICE_MISSING",
          `Installation '${installation.id}' requires missing Service '${contract}'`,
          { details: { outcome: "rejected", installation: installation.id, contract } },
        );
      }
      return { alias, contract, optional: false, provider };
    });
  }
  return consumers;
}

function assignDepths(consumers: readonly InstallationNode[], nodes: Nodes) {
  function* providersOf(node: InstallationNode) {
    for (const binding of node.dependencies) {
      if ("provider" in binding && binding.provider) yield nodes.get(binding.provider)!;
    }
  }

  walkDependencies(consumers, providersOf, {
    leave(node) {
      // Each provider reaches its final depth before any of its consumers leaves.
      if (!node.dependents) return;
      for (const dependent of node.dependents)
        dependent.depth = Math.max(dependent.depth, node.depth + 1);
    },
    cycle(pathNodes) {
      // Bindings walk consumer to provider. Diagnostics trace provider to consumer.
      const path = pathNodes.map(({ record }) => record.id).reverse();
      throw new DougongError(
        "SERVICE_CYCLE",
        `Installation dependency cycle: ${path.join(" -> ")}`,
        {
          details: { outcome: "rejected", dependencyPath: path },
        },
      );
    },
  });
}

// Preserve declaration order within each depth. A local change can skip whole layers.
function groupLayers(nodes: Iterable<InstallationNode>) {
  const layers = Map.groupBy(nodes, (node) => node.depth);
  return Array.from(layers)
    .sort(([left], [right]) => left - right)
    .map(([, layer]) => layer.map((node) => node.record));
}
