import type { Group } from '../composition/declarations.js';
import type { ErrorSnapshot } from '../errors/recorded-failure.js';
import type {
  InstallationRecord,
  ResolvedInstallationDeclaration,
} from '../composition/installation.js';
import type {
  GroupSnapshot,
  HostSnapshot,
  HostStatus,
  InstallationSnapshot,
} from '../inspection/diagnostics.js';
import type { InstallationSet } from '../composition/installation-graph.js';
import type { CommittedState, HealthyState, QuarantinedGraph } from './committed-state.js';

// Everything a Host snapshot may read. The Engine owns each fact; this module only projects them.
interface CommittedFacts {
  readonly name: string;
  readonly status: HostStatus;
  readonly state: CommittedState;
  readonly changing: ReadonlySet<InstallationRecord> | undefined;
  readonly failure: ErrorSnapshot | undefined;
}

export function installationStatus<Phase extends HealthyState['phase']>(
  record: InstallationRecord,
  phase: Phase,
  changing: CommittedFacts['changing'],
): Phase | 'changing' {
  return changing?.has(record) ? 'changing' : phase;
}

export function projectQuarantinedGraph({
  graph,
  declarations,
}: InstallationSet): QuarantinedGraph {
  const installations: InstallationSnapshot[] = [];
  declarations.forEach((declaration, record) => {
    installations.push(projectInstallation(record, declaration, 'quarantined', undefined));
  });
  return Object.freeze({ byId: graph.byId, bindings: graph.bindings, installations });
}

function projectInstallations(state: CommittedState, changing: CommittedFacts['changing']) {
  if (state.phase === 'quarantined') return state.graph.installations;
  const installations: InstallationSnapshot[] = [];
  state.declarations.forEach((declaration, record) => {
    const status = installationStatus(record, state.phase, changing);
    const generation = state.instances?.get(record)?.generation;
    installations.push(projectInstallation(record, declaration, status, generation));
  });
  return installations;
}

export function projectHostSnapshot(
  { name, status, state, changing, failure }: CommittedFacts,
  previous: HostSnapshot | undefined,
): HostSnapshot {
  const next: HostSnapshot = {
    name,
    status,
    stateRevision: state.revision,
    installations: reuse(previous?.installations, projectInstallations(state, changing)),
    groups: reuse(previous?.groups, Array.from(state.groups.values(), projectGroup)),
    bindings: state.graph.bindings,
    error: state.phase === 'quarantined' ? state.failures.snapshot : failure,
  };
  const fields = Object.keys(next) as Array<keyof HostSnapshot>;
  if (previous && fields.every((field) => next[field] === previous[field])) return previous;
  return Object.freeze(next);
}

// Each resolved declaration belongs to one Installation. Removed handles must
// not retain its origin, and a later Installation can reuse the same public id.
const installationSnapshots = new WeakMap<ResolvedInstallationDeclaration, InstallationSnapshot>();

function projectInstallation(
  record: InstallationRecord,
  declaration: ResolvedInstallationDeclaration,
  status: InstallationSnapshot['status'],
  generation: number | undefined,
): InstallationSnapshot {
  const prior = installationSnapshots.get(declaration);
  if (prior?.status === status && prior.generation === generation) return prior;
  const next = Object.freeze({
    id: record.id,
    groupId: record.groupId,
    plugin: declaration.plugin.contracts,
    origin: declaration.origin,
    status,
    generation,
  }) as InstallationSnapshot;
  installationSnapshots.set(declaration, next);
  return next;
}

// A Group handle authorizes removal. A snapshot must expose only its data.
const groupSnapshots = new WeakMap<Group, GroupSnapshot>();

function projectGroup(group: Group) {
  let snapshot = groupSnapshots.get(group);
  if (!snapshot) {
    snapshot = Object.freeze({ id: group.id, parentId: group.parentId });
    groupSnapshots.set(group, snapshot);
  }
  return snapshot;
}

export function reuse<T>(
  previous: ReadonlyArray<T> | undefined,
  next: ReadonlyArray<T>,
): ReadonlyArray<T> {
  if (previous?.length === next.length && next.every((item, index) => item === previous[index]))
    return previous;
  return Object.freeze(next);
}
