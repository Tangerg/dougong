import type { ErrorSnapshot } from "../errors/recorded-failure.js";
import type {
  InstallationRecord,
  ResolvedInstallationDeclaration,
} from "../composition/installation.js";
import type {
  GroupSnapshot,
  HostSnapshot,
  HostStatus,
  InstallationSnapshot,
} from "../inspection/diagnostics.js";
import type { InstallationSet } from "../composition/installation-graph.js";
import type { CommittedState, HealthyState, QuarantinedGraph } from "./committed-state.js";
import type { Instance } from "./instance.js";

// Everything a snapshot may read. The Engine owns each fact; this module only projects them.
export interface ExecutionFacts {
  readonly name: string;
  readonly status: HostStatus;
  readonly state: CommittedState;
  readonly changing: ReadonlySet<InstallationRecord> | undefined;
  readonly unresolved: ReadonlyArray<Instance>;
  readonly failure: ErrorSnapshot | undefined;
}

type InstallationExecution =
  | { readonly status: "running" | "changing"; readonly instance: Instance }
  | { readonly status: "stopped" | "changing" | "quarantined"; readonly instance: undefined };

export function installationStatus<Phase extends HealthyState["phase"]>(
  record: InstallationRecord,
  phase: Phase,
  changing: ExecutionFacts["changing"],
): Phase | "changing" {
  return changing?.has(record) ? "changing" : phase;
}

function installationExecution(
  record: InstallationRecord,
  state: HealthyState,
  changing: ExecutionFacts["changing"],
): InstallationExecution {
  if (state.phase === "running") {
    return {
      status: installationStatus(record, state.phase, changing),
      instance: state.instances.get(record)!,
    };
  }
  return { status: installationStatus(record, state.phase, changing), instance: undefined };
}

export function projectQuarantinedGraph({
  graph,
  declarations,
}: InstallationSet): QuarantinedGraph {
  const installations: InstallationSnapshot[] = [];
  declarations.forEach((declaration, record) => {
    installations.push(
      projectInstallation(record, declaration, { status: "quarantined", instance: undefined }),
    );
  });
  return Object.freeze({
    byId: graph.byId,
    bindings: graph.bindings,
    installations: Object.freeze(installations),
  });
}

function projectInstallations(
  state: CommittedState,
  changing: ExecutionFacts["changing"],
  previous: ReadonlyArray<InstallationSnapshot> | undefined,
  changed: ReadonlySet<InstallationRecord> | undefined,
): ReadonlyArray<InstallationSnapshot> {
  if (state.phase === "quarantined") return reuse(previous, state.graph.installations);
  if (!previous || !changed) {
    const projections: InstallationSnapshot[] = [];
    state.declarations.forEach((declaration, record, index) => {
      projections.push(
        projectInstallation(
          record,
          declaration,
          installationExecution(record, state, changing),
          previous?.[index],
        ),
      );
    });
    return reuse(previous, projections);
  }
  let installations: InstallationSnapshot[] | undefined;
  for (const record of changed) {
    const position = state.graph.positionOf(record);
    const prior = previous[position];
    const next = projectInstallation(
      record,
      state.declarations.get(record)!,
      installationExecution(record, state, changing),
      prior,
    );
    if (next === prior) continue;
    installations ??= [...previous];
    installations[position] = next;
  }
  return installations ? Object.freeze(installations) : previous;
}

function projectGroups(state: CommittedState, previous: HostSnapshot | undefined) {
  if (previous?.stateRevision === state.revision) return previous.groups;
  const groups: GroupSnapshot[] = [];
  for (const { id, parentId } of state.groups.values()) {
    const prior = previous?.groups[groups.length];
    groups.push(
      prior?.id === id && prior.parentId === parentId ? prior : Object.freeze({ id, parentId }),
    );
  }
  return reuse(previous?.groups, groups);
}

export function projectHostSnapshot(
  facts: ExecutionFacts,
  previous: HostSnapshot | undefined,
  changedInstallations: ReadonlySet<InstallationRecord> | undefined,
): HostSnapshot {
  const { state } = facts;
  const unresolved: Array<HostSnapshot["unresolved"][number]> = [];
  for (const instance of facts.unresolved) {
    const prior = previous?.unresolved[unresolved.length];
    const lifetime = instance.lifetime.snapshot();
    unresolved.push(
      prior?.installation === instance.installation.id &&
        prior.generation === instance.generation &&
        prior.lifetime === lifetime
        ? prior
        : Object.freeze({
            installation: instance.installation.id,
            generation: instance.generation,
            lifetime,
          }),
    );
  }
  const next: HostSnapshot = {
    name: facts.name,
    status: facts.status,
    stateRevision: state.revision,
    installations: projectInstallations(
      state,
      facts.changing,
      previous?.installations,
      changedInstallations,
    ),
    groups: projectGroups(state, previous),
    bindings: state.graph.bindings,
    unresolved: reuse(previous?.unresolved, unresolved),
    error: state.phase === "quarantined" ? state.failures.snapshot : facts.failure,
  };
  if (
    previous?.name === next.name &&
    previous.status === next.status &&
    previous.stateRevision === next.stateRevision &&
    previous.installations === next.installations &&
    previous.groups === next.groups &&
    previous.bindings === next.bindings &&
    previous.unresolved === next.unresolved &&
    previous.error === next.error
  )
    return previous;
  return Object.freeze(next);
}

function projectInstallation(
  record: InstallationRecord,
  declaration: ResolvedInstallationDeclaration,
  { status, instance }: InstallationExecution,
  prior?: InstallationSnapshot,
): InstallationSnapshot {
  const lifetime = instance?.lifetime.snapshot();
  if (
    prior?.id === record.id &&
    prior.groupId === record.groupId &&
    prior.plugin === declaration.plugin.contracts &&
    prior.origin === declaration.origin &&
    prior.status === status &&
    prior.generation === instance?.generation &&
    prior.lifetime === lifetime
  )
    return prior;
  const description = {
    id: record.id,
    groupId: record.groupId,
    plugin: declaration.plugin.contracts,
    origin: declaration.origin,
  };
  return Object.freeze(
    instance
      ? { ...description, status, generation: instance.generation, lifetime: lifetime! }
      : { ...description, status, generation: undefined, lifetime: undefined },
  );
}

function reuse<T>(
  previous: ReadonlyArray<T> | undefined,
  next: ReadonlyArray<T>,
): ReadonlyArray<T> {
  if (previous === next) return next;
  if (previous?.length === next.length && next.every((item, index) => item === previous[index]))
    return previous;
  return Object.freeze(next);
}
