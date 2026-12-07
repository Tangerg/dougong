import type { ErrorSnapshot } from "../errors/recorded-failure.js";
import type { InstallationRecord } from "../composition/installation.js";
import type { HostSnapshot, HostStatus, InstallationSnapshot } from "../inspection/diagnostics.js";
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

// A borrow changes one Instance's Lifetime. Unchanged entries keep their identity, so the
// projection does not allocate per Installation and observers can compare entries directly.
export function projectHostSnapshot(facts: ExecutionFacts, previous?: HostSnapshot): HostSnapshot {
  const { state } = facts;
  const installations = reuse(
    previous?.installations,
    Array.from(state.graph.declarations, ([record, declaration], index) => {
      const prior = previous?.installations[index];
      const { status, instance } = installationExecution(record, state, facts.changing);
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
    }),
  );
  const groups = reuse(
    previous?.groups,
    Array.from(state.groups.values(), ({ id, parentId }, index) => {
      const prior = previous?.groups[index];
      return prior?.id === id && prior.parentId === parentId
        ? prior
        : Object.freeze({ id, parentId });
    }),
  );
  const unresolved = reuse(
    previous?.unresolved,
    facts.unresolved.map((instance, index) => {
      const prior = previous?.unresolved[index];
      const lifetime = instance.lifetime.snapshot();
      return prior?.installation === instance.installation.id &&
        prior.generation === instance.generation &&
        prior.lifetime === lifetime
        ? prior
        : Object.freeze({
            installation: instance.installation.id,
            generation: instance.generation,
            lifetime,
          });
    }),
  );
  const error = state.phase === "quarantined" ? state.failures.snapshot : facts.failure;
  if (
    previous?.name === facts.name &&
    previous.status === facts.status &&
    previous.stateRevision === state.revision &&
    previous.installations === installations &&
    previous.groups === groups &&
    previous.bindings === state.graph.bindings &&
    previous.unresolved === unresolved &&
    previous.error === error
  )
    return previous;
  return Object.freeze({
    name: facts.name,
    status: facts.status,
    stateRevision: state.revision,
    installations,
    groups,
    bindings: state.graph.bindings,
    unresolved,
    error,
  });
}

function reuse<T>(previous: ReadonlyArray<T> | undefined, next: T[]): ReadonlyArray<T> {
  if (previous?.length === next.length && next.every((item, index) => item === previous[index]))
    return previous;
  return Object.freeze(next);
}
