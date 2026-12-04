import {
  DougongError,
  changeConflictCode,
  groupConflictCode,
  groupUncommittedCode,
  installationUncommittedCode,
  installationConflictCode,
} from "../errors/dougong-error.js";
import type { ContractRegistry } from "../contracts/contract-registry.js";
import { InstallationGraph } from "./installation-graph.js";
import type { ChangeOperation } from "./change-set.js";
import type { Group } from "./declarations.js";
import { installationIds, type GraphDeclaration, type InstallationRecord } from "./installation.js";
import {
  describeImpact,
  type DeclarationSnapshot,
  type PlanOperation,
  type CompiledChange,
  type DirectImpactKind,
  type PlanReport,
  type PreparedTransition,
} from "./plan.js";

export interface CompositionState {
  readonly revision: number;
  readonly groups: ReadonlyMap<string, Group>;
  readonly graph: InstallationGraph;
}

// Planning sees whether the committed graph runs, never how execution reached that state.
interface ChangeRequest {
  readonly current: CompositionState & { readonly phase: "running" | "stopped" };
  readonly operations: ReadonlyArray<ChangeOperation>;
  readonly contracts: ContractRegistry;
  readonly validity: AbortSignal;
}

export async function compileChange(request: ChangeRequest): Promise<CompiledChange> {
  const { current, operations, contracts, validity } = request;
  if (!operations.length) {
    return {
      report: describeChange(current, [], null, new Map()),
      transition: null,
    };
  }
  const draft = new CompositionDraft(current);
  const planned = operations.map((operation) => Object.freeze(draft.apply(operation)));
  draft.cascadeGroupRemovals();
  const graph = draft.direct.size
    ? await InstallationGraph.build(draft.declarations, contracts, validity)
    : current.graph;
  const affected = current.graph.affectedByTransitionTo(graph, draft.direct.keys());
  const transition: PreparedTransition = Object.freeze({
    intent: "change",
    groups: draft.groups,
    graph,
    affected,
    previousLayers: current.phase === "running" ? current.graph.layersFor(affected) : [],
    candidateLayers: current.phase === "running" ? graph.layersFor(affected) : [],
  });
  return {
    report: describeChange(current, planned, transition, draft.direct),
    transition,
  };
}

// Applies staged operations to a copy of the committed composition; nothing here touches the Host.
class CompositionDraft {
  readonly declarations: Map<InstallationRecord, GraphDeclaration>;
  readonly groups: Map<string, Group>;
  readonly direct = new Map<InstallationRecord, DirectImpactKind>();
  readonly #committed: CompositionState;
  readonly #ids: Set<string>;
  readonly #removedGroups = new Set<Group>();

  constructor(committed: CompositionState) {
    this.#committed = committed;
    this.declarations = new Map(committed.graph.declarations);
    this.groups = new Map(committed.groups);
    this.#ids = new Set(committed.graph.byId.keys());
  }

  apply(operation: ChangeOperation): PlanOperation {
    const { kind } = operation;
    switch (kind) {
      case "group":
      case "removeGroup": {
        const { group } = operation;
        if (kind === "group") this.#createGroup(group, operation.parent);
        else this.#removeGroup(group);
        return { kind, id: group.id, parentId: group.parentId };
      }
      case "install": {
        const { installation, declaration } = operation;
        this.#install(installation, declaration);
        return {
          kind,
          id: installation.id,
          before: undefined,
          after: describeDeclaration(declaration),
        };
      }
      case "configure":
      case "replace": {
        const record = operation.installation;
        const previous = this.#declared(record);
        const declaration =
          kind === "configure"
            ? Object.freeze({
                plugin: previous.plugin,
                origin: previous.origin,
                configurationInput: operation.configuration,
              })
            : operation.declaration;
        this.declarations.set(record, declaration);
        this.direct.set(record, "updated");
        return {
          kind,
          id: record.id,
          before: describeDeclaration(previous),
          after: describeDeclaration(declaration),
        };
      }
      case "remove": {
        const record = operation.installation;
        const previous = this.#declared(record);
        this.declarations.delete(record);
        this.direct.set(record, "removed");
        return { kind, id: record.id, before: describeDeclaration(previous), after: undefined };
      }
    }
  }

  // Group expresses installation ownership, so its removal takes every owned Installation with it.
  cascadeGroupRemovals() {
    if (!this.#removedGroups.size) return;
    const children = Map.groupBy(this.groups.values(), (group) => group.parentId);
    // The Set visits each overlapping ownership subtree once, including descendants added during traversal.
    for (const group of this.#removedGroups) {
      if (this.#committed.groups.get(group.id) !== group)
        throw new DougongError(
          changeConflictCode,
          "Group creation conflicts with ancestor removal: " + group.id,
        );
      this.groups.delete(group.id);
      for (const child of children.get(group.id) ?? []) this.#removedGroups.add(child);
    }
    for (const record of this.declarations.keys()) {
      if (!record.group || !this.#removedGroups.has(record.group)) continue;
      if (this.direct.has(record))
        throw new DougongError(
          changeConflictCode,
          "Installation change conflicts with Group removal: " + record.id,
        );
      this.declarations.delete(record);
      this.direct.set(record, "removed");
    }
  }

  #createGroup(group: Group, parent: Group | undefined) {
    if (this.groups.has(group.id))
      throw new DougongError(groupConflictCode, "Group id is already installed: " + group.id);
    this.#requireGroup(parent);
    this.groups.set(group.id, group);
  }

  #removeGroup(group: Group) {
    if (this.#committed.groups.get(group.id) !== group)
      throw new DougongError(groupUncommittedCode, "Group is not committed: " + group.id);
    this.#removedGroups.add(group);
  }

  #install(record: InstallationRecord, declaration: GraphDeclaration) {
    if (this.#ids.has(record.id))
      throw new DougongError(
        installationConflictCode,
        "Installation id is already installed: " + record.id,
      );
    this.#requireGroup(record.group);
    this.#ids.add(record.id);
    this.declarations.set(record, declaration);
    this.direct.set(record, "installed");
  }

  #declared(record: InstallationRecord) {
    const declaration = this.declarations.get(record);
    if (!declaration)
      throw new DougongError(
        installationUncommittedCode,
        "Installation is not committed: " + record.id,
      );
    return declaration;
  }

  // Edges are immutable. Authenticate a new edge before IDs can be used for subtree traversal.
  #requireGroup(group: Group | undefined) {
    if (group && this.groups.get(group.id) !== group)
      throw new DougongError(groupUncommittedCode, "Group is not committed: " + group.id);
  }
}

function describeChange(
  current: ChangeRequest["current"],
  operations: ReadonlyArray<PlanOperation>,
  transition: PreparedTransition | null,
  direct: ReadonlyMap<InstallationRecord, DirectImpactKind>,
): PlanReport {
  const graph = transition?.graph ?? current.graph;
  const affected = transition?.affected ?? new Set<InstallationRecord>();
  const running = current.phase === "running";
  const candidates = running
    ? (transition?.candidateLayers.flat() ?? [])
    : Array.from(direct.keys()).filter((record) => graph.declarations.has(record));
  return Object.freeze({
    baseStateRevision: current.revision,
    operations: Object.freeze(operations),
    bindings: Object.freeze({
      before: current.graph.bindings,
      after: graph.bindings,
    }),
    impact: describeImpact(current.graph, graph, affected, direct),
    stopOrder: installationIds(transition?.previousLayers.flat().reverse() ?? []),
    candidates: Object.freeze({
      action: running ? "prepare" : "declare",
      installations: Object.freeze(
        candidates.map((record) =>
          Object.freeze({ id: record.id, origin: graph.declarationFor(record).origin }),
        ),
      ),
    }),
  });
}

function describeDeclaration(declaration: GraphDeclaration): DeclarationSnapshot {
  return Object.freeze({ plugin: declaration.plugin.contracts, origin: declaration.origin });
}
