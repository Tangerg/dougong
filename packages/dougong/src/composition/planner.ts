import { DougongError } from "../errors/dougong-error.js";
import { InstallationGraph } from "./installation-graph.js";
import type { ChangeOperation } from "./change-set.js";
import type { Group } from "./declarations.js";
import {
  installationIds,
  type GraphDeclaration,
  type InstallationRecord,
  type StagedInstallationDeclaration,
} from "./installation.js";
import {
  describeImpact,
  type DeclarationSnapshot,
  type PlanOperation,
  type CompiledChange,
  type PlanReport,
  type PreparedTransition,
} from "./plan.js";

const changeConflictCode = "CHANGE_CONFLICT";
const groupUncommittedCode = "GROUP_UNCOMMITTED";

export interface CompositionState {
  readonly revision: number;
  readonly groups: ReadonlyMap<string, Group>;
  readonly graph: InstallationGraph;
}

// Planning sees whether the committed graph runs, never how execution reached that state.
interface ChangeRequest {
  readonly current: CompositionState & { readonly phase: "running" | "stopped" };
  readonly operations: ReadonlyArray<ChangeOperation>;
  readonly validity: AbortSignal;
}

export async function compileChange(request: ChangeRequest): Promise<CompiledChange> {
  const { current, operations, validity } = request;
  if (!operations.length) {
    return {
      report: describeChange(current, [], null, []),
      transition: null,
    };
  }
  const draft = new CompositionDraft(current);
  const planned = operations.map((operation) => Object.freeze(draft.apply(operation)));
  draft.cascadeGroupRemovals();
  const graph = draft.edits.size ? await draft.buildGraph(validity) : current.graph;
  const affected = current.graph.affectedByTransitionTo(graph, draft.edits.keys());
  const transition: PreparedTransition = Object.freeze({
    intent: "change",
    groups: draft.groups,
    graph,
    affected,
    previousLayers: current.phase === "running" ? current.graph.layersFor(affected) : [],
    candidateLayers: current.phase === "running" ? graph.layersFor(affected) : [],
  });
  return {
    report: describeChange(current, planned, transition, draft.edits.keys()),
    transition,
  };
}

class CompositionDraft {
  readonly edits = new Map<InstallationRecord, StagedInstallationDeclaration | null>();
  readonly #committed: CompositionState;
  readonly #addedIds = new Set<string>();
  readonly #removedGroups = new Set<Group>();
  #editedGroups: Map<string, Group> | undefined;

  constructor(committed: CompositionState) {
    this.#committed = committed;
  }

  get groups(): ReadonlyMap<string, Group> {
    return this.#editedGroups ?? this.#committed.groups;
  }

  #writableGroups() {
    return (this.#editedGroups ??= new Map(this.#committed.groups));
  }

  buildGraph(validity: AbortSignal) {
    const declarations = new Map<InstallationRecord, GraphDeclaration>(
      this.#committed.graph.declarations,
    );
    for (const [record, declaration] of this.edits) {
      if (declaration === null) declarations.delete(record);
      else declarations.set(record, declaration);
    }
    return InstallationGraph.build(declarations, validity);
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
        this.edits.set(record, declaration);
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
        this.edits.set(record, null);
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
      this.#writableGroups().delete(group.id);
      for (const child of children.get(group.id) ?? []) this.#removedGroups.add(child);
    }
    for (const [record, declaration] of this.edits) {
      if (declaration !== null && record.group && this.#removedGroups.has(record.group))
        throw new DougongError(
          changeConflictCode,
          "Installation change conflicts with Group removal: " + record.id,
        );
    }
    for (const record of this.#committed.graph.membersOf(this.#removedGroups))
      this.edits.set(record, null);
  }

  #createGroup(group: Group, parent: Group | undefined) {
    if (this.groups.has(group.id))
      throw new DougongError("GROUP_CONFLICT", "Group id is already installed: " + group.id);
    this.#requireGroup(parent);
    this.#writableGroups().set(group.id, group);
  }

  #removeGroup(group: Group) {
    if (this.#committed.groups.get(group.id) !== group)
      throw new DougongError(groupUncommittedCode, "Group is not committed: " + group.id);
    this.#removedGroups.add(group);
  }

  #install(record: InstallationRecord, declaration: StagedInstallationDeclaration) {
    if (this.#committed.graph.byId.has(record.id) || this.#addedIds.has(record.id))
      throw new DougongError(
        "INSTALLATION_CONFLICT",
        "Installation id is already installed: " + record.id,
      );
    this.#requireGroup(record.group);
    this.#addedIds.add(record.id);
    this.edits.set(record, declaration);
  }

  #declared(record: InstallationRecord) {
    const declaration = this.#committed.graph.declarations.get(record);
    if (!declaration)
      throw new DougongError(
        "INSTALLATION_UNCOMMITTED",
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
  changed: Iterable<InstallationRecord>,
): PlanReport {
  const graph = transition?.graph ?? current.graph;
  const affected = transition?.affected ?? new Set<InstallationRecord>();
  const running = current.phase === "running";
  const candidates = running
    ? (transition?.candidateLayers.flat() ?? [])
    : Array.from(changed).filter((record) => graph.declarations.has(record));
  return Object.freeze({
    baseStateRevision: current.revision,
    operations: Object.freeze(operations),
    bindings: Object.freeze({
      before: current.graph.bindings,
      after: graph.bindings,
    }),
    impact: describeImpact(current.graph, graph, affected),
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
