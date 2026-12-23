import satisfies from 'semver/functions/satisfies.js';
import type { CancellationSignal } from 'dougong';
import { walkDependencies } from 'dougong/advanced';
import type { ArtifactOrigin } from '../artifacts/artifact.js';
import type { Registration, RegistrationRecord, Selection } from './registration.js';
import { PlatformError, artifactPlanningPhase } from '../errors/platform-error.js';
import {
  registrationDependencyMissingCode,
  registrationDependencyIncompatibleCode,
  registrationDependencyInactiveCode,
  registrationCycleCode,
} from '../errors/error-codes.js';

type ActivationBlockerCode =
  | typeof registrationDependencyMissingCode
  | typeof registrationDependencyIncompatibleCode
  | typeof registrationDependencyInactiveCode
  | typeof registrationCycleCode;

export interface ActivationBlocker {
  readonly code: ActivationBlockerCode;
  readonly message: string;
  readonly dependencyPath: ReadonlyArray<string>;
}

// Preview validates only the delivery graph; admission, module and configuration validation,
// Core binding and setup run during activation itself.
export interface ActivationPreview {
  readonly removals: ReadonlyArray<{
    readonly registrationId: string;
    readonly selectionRevision: number;
  }>;
  readonly selections: ReadonlyArray<{
    readonly registrationId: string;
    readonly selectionRevision: number;
    readonly origin: ArtifactOrigin;
    readonly action: 'install' | 'update' | 'reuse';
  }>;
  readonly blockers: ReadonlyArray<ActivationBlocker>;
}

export interface ActivationPreviewOptions<Reference> {
  readonly remove?: ReadonlyArray<Registration<Reference>>;
}

export interface ActivationOptions<Reference> extends ActivationPreviewOptions<Reference> {
  readonly signal?: CancellationSignal;
}

export class ActivationPlan<Reference> {
  readonly selections: ReadonlySet<Selection<Reference>>;
  readonly removals: ReadonlySet<Selection<Reference>>;
  readonly #registrations: ReadonlyMap<string, RegistrationRecord<Reference>>;
  // Captured selections cannot change, so neither can the blockers among them.
  readonly #closureBlockers: ReadonlyArray<ActivationBlocker>;

  constructor(
    registrations: ReadonlyMap<string, RegistrationRecord<Reference>>,
    roots: ReadonlyArray<RegistrationRecord<Reference>>,
    removing: ReadonlyArray<RegistrationRecord<Reference>> = [],
  ) {
    this.removals = new Set(removing.map(({ selection }) => selection));
    const closure = selectClosure(registrations, roots, this.removals);
    this.selections = closure.selections;
    this.#closureBlockers = closure.blockers;
    this.#registrations = registrations;
    Object.freeze(this);
  }

  // A different Core commit can change which selections need work while modules load.
  pendingSelections() {
    return [...this.selections].filter(({ action }) => action !== 'reuse');
  }

  preview(): ActivationPreview {
    return Object.freeze({
      removals: Object.freeze(
        Array.from(this.removals, ({ registration, revision }) =>
          Object.freeze({
            registrationId: registration.id,
            selectionRevision: revision,
          }),
        ),
      ),
      selections: Object.freeze(
        Array.from(this.selections, (selection) =>
          Object.freeze({
            registrationId: selection.registration.id,
            selectionRevision: selection.revision,
            origin: selection.artifact.origin,
            action: selection.action,
          }),
        ),
      ),
      blockers: Object.freeze(this.#blockers()),
    });
  }

  assertValid() {
    const blockers = this.#blockers();
    if (blockers.length) throw blockedActivation(blockers);
  }

  // Other installed Registrations must accept what this activation changes. Which of them
  // are installed can change until it commits.
  #blockers() {
    const blockers = [...this.#closureBlockers];
    const versions = new Map<string, string | undefined>();
    for (const { registration } of this.removals) versions.set(registration.name, undefined);
    for (const { registration, artifact } of this.pendingSelections())
      versions.set(registration.name, artifact.origin.manifest.version);
    if (!versions.size) return blockers;
    for (const { name: consumer, selection, activeOrigin } of this.#registrations.values()) {
      if (!activeOrigin || this.selections.has(selection) || this.removals.has(selection)) continue;
      const { dependencies } = activeOrigin.manifest;
      for (const [name, version] of versions) {
        const range = dependencies[name];
        if (range === undefined || (version !== undefined && satisfies(version, range))) continue;
        const path = [consumer, name];
        blockers.push(dependencyBlocker(registrationDependencyInactiveCode, path, range, version));
      }
    }
    return blockers;
  }
}

function selectClosure<Reference>(
  registrations: ReadonlyMap<string, RegistrationRecord<Reference>>,
  roots: ReadonlyArray<RegistrationRecord<Reference>>,
  removals: ReadonlySet<Selection<Reference>>,
) {
  const selections = new Set<Selection<Reference>>();
  const blockers: ActivationBlocker[] = [];
  const parents = new Map<string, string | undefined>();
  const available = (name: string) => {
    const record = registrations.get(name);
    return record && !removals.has(record.selection) ? record : undefined;
  };
  for (const { name } of roots) {
    if (available(name)) continue;
    const message = `Activation requires removed Registration '${name}'`;
    blockers.push(blocker(registrationDependencyMissingCode, message, [name]));
  }
  walkDependencies(
    roots.filter(({ name }) => available(name)),
    ({ selectedArtifact }) =>
      Object.keys(selectedArtifact.origin.manifest.dependencies)
        .map((name) => available(name))
        .filter((record) => record !== undefined),
    {
      enter(record, parent) {
        parents.set(record.name, parent?.name);
      },
      leave(record) {
        selections.add(record.selection);
      },
      cycle(records) {
        const path = records.map(({ name }) => name);
        const message = `Registration dependency cycle: ${path.join(' -> ')}`;
        blockers.push(blocker(registrationCycleCode, message, path));
      },
    },
  );
  for (const { registration, artifact } of selections) {
    for (const [name, range] of Object.entries(artifact.origin.manifest.dependencies)) {
      const version = available(name)?.selectedArtifact.origin.manifest.version;
      if (version !== undefined && satisfies(version, range)) continue;
      const path = [name, registration.name];
      for (let parent = parents.get(registration.name); parent; parent = parents.get(parent))
        path.push(parent);
      path.reverse();
      blockers.push(dependencyBlocker(registrationDependencyMissingCode, path, range, version));
    }
  }
  return { selections, blockers };
}

function dependencyBlocker(
  missingCode: ActivationBlockerCode,
  path: ReadonlyArray<string>,
  range: string,
  version: string | undefined,
) {
  const [consumer, dependency] = path.slice(-2);
  const requirement = `Registration '${consumer}' requires '${dependency}'`;
  return version === undefined
    ? blocker(missingCode, `${requirement} to be installed`, path)
    : blocker(
        registrationDependencyIncompatibleCode,
        `${requirement} ${range}, candidate ${version}`,
        path,
      );
}

function blocker(
  code: ActivationBlockerCode,
  message: string,
  dependencyPath: ReadonlyArray<string>,
): ActivationBlocker {
  return Object.freeze({ code, message, dependencyPath: Object.freeze(dependencyPath) });
}

function blockedActivation(blockers: ReadonlyArray<ActivationBlocker>) {
  const errors = blockers.map(
    ({ code, message, dependencyPath }) =>
      new PlatformError(code, message, {
        details: { outcome: 'rejected', phase: artifactPlanningPhase, dependencyPath },
      }),
  );
  return errors.length === 1 ? errors[0] : new AggregateError(errors, 'Activation is blocked');
}
