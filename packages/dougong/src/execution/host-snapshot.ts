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
import type { CommittedState } from "./committed-state.js";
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

export function installationExecution(
  record: InstallationRecord,
  state: CommittedState,
  changing: ReadonlySet<InstallationRecord> | undefined,
): InstallationExecution {
  const isChanging = changing?.has(record) ?? false;
  if (state.phase === "running")
    return { status: isChanging ? "changing" : "running", instance: state.instances.get(record)! };
  if (state.phase === "quarantined") return { status: "quarantined", instance: undefined };
  return { status: isChanging ? "changing" : "stopped", instance: undefined };
}

// Between commits and transitions, Lifetime activity such as a borrow changes only the entry of its
// own Installation. A projection patches those entries while the committed state, the transition and
// the recorded failure are the same objects it last projected from; anything else projects every
// fact again. Lifetime reports each change to its snapshot, except sealing, which the Engine performs
// only as part of a transition or quarantine. Unchanged entries keep their identity.
export class HostSnapshotProjection {
  #basis: Pick<ExecutionFacts, "state" | "changing" | "failure"> | undefined;
  readonly #changed = new Set<InstallationRecord>();

  lifetimeChanged(record: InstallationRecord) {
    this.#changed.add(record);
  }

  project(facts: ExecutionFacts, previous: HostSnapshot | undefined): HostSnapshot {
    const basis = this.#basis;
    const snapshot =
      previous &&
      facts.state.phase !== "quarantined" &&
      basis?.state === facts.state &&
      basis.changing === facts.changing &&
      basis.failure === facts.failure
        ? patchInstallations(facts, previous, this.#changed)
        : projectAll(facts, previous);
    this.#changed.clear();
    this.#basis = { state: facts.state, changing: facts.changing, failure: facts.failure };
    return snapshot;
  }
}

function patchInstallations(
  { state, changing }: ExecutionFacts,
  previous: HostSnapshot,
  changed: ReadonlySet<InstallationRecord>,
): HostSnapshot {
  let installations: InstallationSnapshot[] | undefined;
  for (const record of changed) {
    const position = state.graph.positionOf(record);
    const prior = previous.installations[position];
    const next = projectInstallation(
      record,
      state.graph.declarationFor(record),
      state,
      changing,
      prior,
    );
    if (next === prior) continue;
    installations ??= [...previous.installations];
    installations[position] = next;
  }
  if (!installations) return previous;
  return Object.freeze({ ...previous, installations: Object.freeze(installations) });
}

function projectAll(facts: ExecutionFacts, previous: HostSnapshot | undefined): HostSnapshot {
  const { state } = facts;
  const installations: InstallationSnapshot[] = [];
  for (const [record, declaration] of state.graph.declarations) {
    const prior = previous?.installations[installations.length];
    installations.push(projectInstallation(record, declaration, state, facts.changing, prior));
  }
  const groups: GroupSnapshot[] = [];
  for (const { id, parentId } of state.groups.values()) {
    const prior = previous?.groups[groups.length];
    groups.push(
      prior?.id === id && prior.parentId === parentId ? prior : Object.freeze({ id, parentId }),
    );
  }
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
    installations: reuse(previous?.installations, installations),
    groups: reuse(previous?.groups, groups),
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
  state: CommittedState,
  changing: ReadonlySet<InstallationRecord> | undefined,
  prior: InstallationSnapshot | undefined,
): InstallationSnapshot {
  const { status, instance } = installationExecution(record, state, changing);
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
  ) as InstallationSnapshot;
}

function reuse<T>(previous: ReadonlyArray<T> | undefined, next: T[]): ReadonlyArray<T> {
  if (previous?.length === next.length && next.every((item, index) => item === previous[index]))
    return previous;
  return Object.freeze(next);
}
