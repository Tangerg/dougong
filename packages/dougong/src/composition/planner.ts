import {
  DougongError,
  changeConflictCode,
  groupConflictCode,
  groupUncommittedCode,
  installationUncommittedCode,
  installationConflictCode,
} from "../contracts/errors.js";
import type { ContractRegistry } from "../contracts/contract-registry.js";
import type { InstallationGraph } from "./installation-graph.js";
import type { CapturedInstallationUpdate, ChangeOperation } from "./change-set.js";
import type { GroupNode } from "./group.js";
import {
  installationIds,
  type InstallationDeclaration,
  type InstallationRecord,
} from "./installation.js";
import {
  describeImpact,
  describeOperations,
  type CompiledChange,
  type DirectImpactKind,
  type PlanReport,
} from "./plan.js";

export interface CompositionState {
  readonly revision: number;
  readonly groups: ReadonlyMap<string, GroupNode>;
  readonly graph: InstallationGraph;
}

// Planning sees whether the committed graph runs, never how execution reached that state.
interface ChangeRequest {
  readonly current: CompositionState;
  readonly running: boolean;
  readonly operations: ReadonlyArray<ChangeOperation>;
  readonly contracts: ContractRegistry;
  readonly validity: AbortSignal;
}

export async function compileChange(request: ChangeRequest): Promise<CompiledChange> {
  const { current, operations, contracts, validity } = request;
  if (!operations.length) {
    return {
      report: describeChange(request, current.graph, new Set(), new Map()),
      transition: null,
    };
  }
  const draft = new CompositionDraft(current);
  for (const operation of operations) draft.apply(operation);
  draft.cascadeGroupRemovals();
  draft.assertGroupsCommitted();
  const graph = draft.direct.size
    ? await current.graph.rebuild(draft.declarations, contracts, validity)
    : current.graph;
  const affected = current.graph.affectedByTransitionTo(graph, [...draft.direct.keys()]);
  return {
    report: describeChange(request, graph, affected, draft.direct),
    transition: Object.freeze({
      intent: "change",
      groups: draft.groups,
      graph,
      affected,
    }),
  };
}

// Applies staged operations to a copy of the committed composition; nothing here touches the Host.
class CompositionDraft {
  readonly declarations: Map<InstallationRecord, InstallationDeclaration>;
  readonly groups: Map<string, GroupNode>;
  readonly direct = new Map<InstallationRecord, DirectImpactKind>();
  readonly #committed: CompositionState;
  readonly #ids: Set<string>;
  readonly #removedGroups = new Set<GroupNode>();

  constructor(committed: CompositionState) {
    this.#committed = committed;
    this.declarations = new Map(committed.graph.declarations);
    this.groups = new Map(committed.groups);
    this.#ids = new Set(committed.graph.byId.keys());
  }

  apply(operation: ChangeOperation) {
    switch (operation.kind) {
      case "group":
        return this.#createGroup(operation.group);
      case "removeGroup":
        return this.#removeGroup(operation.group);
      case "install":
        return this.#install(operation.installation, operation.declaration);
      case "update":
        return this.#update(operation.installation, operation.update);
      case "remove":
        return this.#remove(operation.installation);
    }
  }

  // Group expresses installation ownership, so its removal takes every owned Installation with it.
  cascadeGroupRemovals() {
    if (!this.#removedGroups.size) return;
    const children = Map.groupBy(this.groups.values(), (group) => group.parent);
    // The Set visits each overlapping ownership subtree once, including descendants added during traversal.
    for (const group of this.#removedGroups) {
      if (this.#committed.groups.get(group.id) !== group)
        throw new DougongError(
          changeConflictCode,
          "Group creation conflicts with ancestor removal: " + group.id,
        );
      this.groups.delete(group.id);
      for (const child of children.get(group) ?? []) this.#removedGroups.add(child);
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

  #createGroup(group: GroupNode) {
    if (this.groups.has(group.id))
      throw new DougongError(groupConflictCode, "Group id is already installed: " + group.id);
    this.groups.set(group.id, group);
  }

  #removeGroup(group: GroupNode) {
    if (this.#committed.groups.get(group.id) !== group)
      throw new DougongError(groupUncommittedCode, "Group is not committed: " + group.id);
    this.#removedGroups.add(group);
  }

  #install(record: InstallationRecord, declaration: InstallationDeclaration) {
    if (this.#ids.has(record.id))
      throw new DougongError(
        installationConflictCode,
        "Installation id is already installed: " + record.id,
      );
    this.#ids.add(record.id);
    this.declarations.set(record, declaration);
    this.direct.set(record, "installed");
  }

  #update(record: InstallationRecord, update: CapturedInstallationUpdate) {
    const previous = this.#declared(record);
    this.declarations.set(
      record,
      Object.freeze(
        update.kind === "replace"
          ? {
              plugin: update.plugin,
              configurationInput: update.configuration
                ? update.configuration.value
                : previous.configurationInput,
              origin: update.origin,
            }
          : {
              plugin: previous.plugin,
              configurationInput: update.configuration,
              origin: previous.origin,
            },
      ),
    );
    this.direct.set(record, "updated");
  }

  #remove(record: InstallationRecord) {
    this.#declared(record);
    this.declarations.delete(record);
    this.direct.set(record, "removed");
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

  // Every Group is created with an existing immutable parent. Membership of the direct edge suffices.
  assertGroupsCommitted() {
    for (const group of this.groups.values()) {
      const parent = group.parent;
      if (parent && this.groups.get(parent.id) !== parent)
        throw new DougongError(groupUncommittedCode, "Group parent is not committed: " + parent.id);
    }
    for (const record of this.declarations.keys()) {
      if (record.group && this.groups.get(record.group.id) !== record.group)
        throw new DougongError(
          groupUncommittedCode,
          "Installation Group is not committed: " + record.group.id,
        );
    }
  }
}

function describeChange(
  { current, running, operations }: ChangeRequest,
  graph: InstallationGraph,
  affected: ReadonlySet<InstallationRecord>,
  direct: ReadonlyMap<InstallationRecord, DirectImpactKind>,
): PlanReport {
  const ordered = (order: ReadonlyArray<InstallationRecord>) =>
    running && affected.size
      ? order.filter((record) => affected.has(record)).map((record) => record.id)
      : [];
  return Object.freeze({
    baseStateRevision: current.revision,
    operations: describeOperations(operations, current.graph, graph),
    bindings: Object.freeze({
      before: current.graph.bindings(),
      after: graph.bindings(),
    }),
    affectedInstallations: installationIds(affected),
    reasons: describeImpact(current.graph, graph, affected, direct),
    stopOrder: Object.freeze(ordered(current.graph.order).reverse()),
    prepareOrder: Object.freeze(ordered(graph.order)),
  });
}
