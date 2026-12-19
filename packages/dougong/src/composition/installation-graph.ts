import { walkDependencies } from "../primitives/walk-dependencies.js";
import { DougongError } from "../errors/dougong-error.js";
import type { Group } from "./declarations.js";
import type { CapturedPlugin, PluginContractDescriptor } from "./plugin.js";
import type {
  InstallationRecord,
  PluginSource,
  ResolvedInstallationDeclaration,
} from "./installation.js";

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
    previous.length === next.length &&
    before.serviceRequirements.length === after.serviceRequirements.length &&
    previous.every(({ id }, index) => id === next[index]!.id) &&
    before.serviceRequirements.every(({ id, optional }, index) => {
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
  readonly serviceRequirements: CapturedPlugin["serviceRequirements"];
  depth: number;
  dependents: Set<InstallationNode> | undefined;
}

type Nodes = ReadonlyMap<InstallationRecord, InstallationNode>;

export type InstallationValues<Value> = Pick<
  InstallationTable<Value>,
  "get" | "copyFor" | "forEach"
>;

// Declarations and Instances share their graph's index. A draft owns its rows, so
// competing Plans and a failed preparation cannot write into a committed version.
export class InstallationTable<Value> {
  readonly #nodes: Nodes;
  #values: Value[] = [];

  constructor(nodes: Nodes) {
    this.#nodes = nodes;
  }

  forEach(visit: (value: Value, record: InstallationRecord, position: number) => void) {
    for (const { record, position } of this.#nodes.values())
      visit(this.#values[position]!, record, position);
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
  #bindingReport: ReadonlyArray<BindingReport> | undefined;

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
    const consumers: InstallationNode[] = [];
    const add = (record: InstallationRecord, { plugin }: PluginSource) => {
      byId.set(record.id, record);
      const node: InstallationNode = {
        record,
        position: nodes.size,
        serviceRequirements: plugin.serviceRequirements,
        depth: 0,
        dependents: undefined,
      };
      registerServices(node, plugin.contracts, providers);
      nodes.set(record, node);
      if (record.group) this.#groupsWithMembers.add(record.group);
      if (node.serviceRequirements.length) consumers.push(node);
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
    bindRequirements(consumers, providers);
    assignDepths(consumers, providers);
    this.#nodes = nodes;
    this.byId = byId;
    this.layers = Object.freeze(groupLayers(nodes.values()).map((layer) => Object.freeze(layer)));
    this.order = Object.freeze(this.layers.flat());
    this.#providers = providers;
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
    return groupLayers(selected.sort((a, b) => a.position - b.position));
  }

  get bindings(): ReadonlyArray<BindingReport> {
    if (this.#bindingReport) return this.#bindingReport;
    const report: BindingReport[] = [];
    for (const record of this.order) {
      for (const { id: contract, optional } of this.#nodes.get(record)!.serviceRequirements) {
        const installation = record.id;
        const provider = this.providerOf(contract);
        report.push(
          Object.freeze(
            optional
              ? { installation, contract, optional: true, provider: provider?.id }
              : { installation, contract, optional: false, provider: provider!.id },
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
  node: InstallationNode,
  { provides }: PluginContractDescriptor,
  providers: Map<string, InstallationNode>,
) {
  for (const { id } of provides) {
    const previous = providers.get(id)?.record;
    if (previous) {
      const installation = node.record;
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
    providers.set(id, node);
  }
}

function bindRequirements(
  consumers: readonly InstallationNode[],
  providers: ReadonlyMap<string, InstallationNode>,
) {
  for (const node of consumers) {
    for (const { id: contract, optional } of node.serviceRequirements) {
      const provider = providers.get(contract);
      if (provider) (provider.dependents ??= new Set()).add(node);
      else if (!optional) {
        const installation = node.record.id;
        throw new DougongError(
          "SERVICE_MISSING",
          `Installation '${installation}' requires missing Service '${contract}'`,
          { details: { outcome: "rejected", installation, contract } },
        );
      }
    }
  }
}

function assignDepths(
  consumers: readonly InstallationNode[],
  providers: ReadonlyMap<string, InstallationNode>,
) {
  function* providersOf(node: InstallationNode) {
    for (const { id } of node.serviceRequirements) {
      const provider = providers.get(id);
      if (provider) yield provider;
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
