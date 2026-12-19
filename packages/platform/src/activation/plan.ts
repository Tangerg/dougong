import type { CancellationSignal } from "dougong";
import { walkDependencies } from "dougong/advanced";
import satisfies from "semver/functions/satisfies.js";
import type { ArtifactOrigin } from "../artifacts/artifact.js";
import type { Registration, RegistrationRecord, Selection } from "./registration.js";
import { PlatformError, artifactPlanningPhase } from "../errors/platform-error.js";
import {
  registrationDependencyMissingCode,
  registrationDependencyIncompatibleCode,
  registrationDependencyInactiveCode,
  registrationCycleCode,
} from "../errors/error-codes.js";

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
    readonly action: "install" | "update" | "reuse";
  }>;
  readonly blockers: ReadonlyArray<ActivationBlocker>;
}

export interface ActivationPreviewOptions<Reference> {
  readonly remove?: ReadonlyArray<Registration<Reference>>;
}

export interface ActivationOptions<Reference> extends ActivationPreviewOptions<Reference> {
  readonly signal?: CancellationSignal;
}

interface CommittedGraph {
  readonly revision: number;
  readonly validated: boolean;
}

export class ActivationPlan<Reference> {
  readonly selections: ReadonlySet<Selection<Reference>>;
  readonly removals: ReadonlySet<Selection<Reference>>;
  readonly #registrations: ReadonlyMap<string, RegistrationRecord<Reference>>;
  readonly #parents: ReadonlyMap<string, string | undefined>;
  readonly #rootBlockers: ReadonlyArray<ActivationBlocker>;
  #checkedAgainst: number | undefined;

  constructor(
    registrations: ReadonlyMap<string, RegistrationRecord<Reference>>,
    roots: ReadonlyArray<RegistrationRecord<Reference>>,
    removing: ReadonlyArray<RegistrationRecord<Reference>> = [],
  ) {
    const selections = new Set<Selection<Reference>>();
    const blockers: ActivationBlocker[] = [];
    const removals = new Set(removing.map((record) => record.selection));
    const parents = new Map<string, string | undefined>();
    const admitted = roots.filter((root) => {
      if (!removals.has(root.selection)) return true;
      blockers.push(
        blocker(
          registrationDependencyMissingCode,
          `Activation requires removed Registration '${root.name}'`,
          [root.name],
        ),
      );
      return false;
    });
    walkDependencies(
      admitted,
      function* (registration) {
        for (const name of Object.keys(
          registration.selectedArtifact.origin.manifest.dependencies,
        )) {
          const dependency = registrations.get(name);
          if (dependency && !removals.has(dependency.selection)) yield dependency;
        }
      },
      {
        enter(registration, parent) {
          parents.set(registration.name, parent?.name);
        },
        leave(registration) {
          selections.add(registration.selection);
        },
      },
    );
    this.selections = selections;
    this.removals = removals;
    this.#registrations = registrations;
    this.#parents = parents;
    this.#rootBlockers = Object.freeze(blockers);
    Object.freeze(this);
  }

  *affected() {
    yield* this.selections;
    yield* this.removals;
  }

  // A different Core commit can change which selections need work while modules load.
  pendingSelections() {
    const pending: Selection<Reference>[] = [];
    for (const selection of this.selections) {
      if (selection.action !== "reuse") pending.push(selection);
    }
    return pending;
  }

  preview(graph: CommittedGraph): ActivationPreview {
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
      blockers: Object.freeze(this.#blockers(graph)),
    });
  }

  assertValid(graph: CommittedGraph) {
    // Captured selections cannot change. Only a Core commit can change the retained origins.
    if (this.#checkedAgainst === graph.revision) return;
    assertNoBlockers(this.#blockers(graph));
    this.#checkedAgainst = graph.revision;
  }

  #blockers(graph: CommittedGraph) {
    if (graph.validated && !this.removals.size && !this.pendingSelections().length) return [];
    const candidate = new Map<string, ArtifactOrigin>();
    for (const registration of this.#registrations.values()) {
      if (this.removals.has(registration.selection)) continue;
      const origin = registration.activeOrigin;
      if (origin) candidate.set(registration.name, origin);
    }
    for (const selection of this.selections)
      candidate.set(selection.registration.name, selection.artifact.origin);
    const blockers = [...this.#rootBlockers];
    validateArtifacts(candidate, this.#parents, blockers);
    return blockers;
  }
}

function validateArtifacts(
  candidate: ReadonlyMap<string, ArtifactOrigin>,
  parents: ReadonlyMap<string, string | undefined>,
  blockers: ActivationBlocker[],
) {
  const dependencyPath = (name: string, dependency: string) => {
    const path = [dependency, name];
    for (let parent = parents.get(name); parent !== undefined; parent = parents.get(parent))
      path.push(parent);
    return path.reverse();
  };
  walkDependencies(
    candidate.keys(),
    function* (name) {
      const artifact = candidate.get(name)!;
      for (const [dependencyName, range] of Object.entries(artifact.manifest.dependencies)) {
        const dependency = candidate.get(dependencyName);
        if (!dependency) {
          blockers.push(
            blocker(
              parents.has(name)
                ? registrationDependencyMissingCode
                : registrationDependencyInactiveCode,
              `Registration '${name}' requires '${dependencyName}' to be installed`,
              dependencyPath(name, dependencyName),
            ),
          );
        } else {
          if (!satisfies(dependency.manifest.version, range))
            blockers.push(
              blocker(
                registrationDependencyIncompatibleCode,
                `Registration '${name}' requires '${dependencyName}' ${range}, candidate ${dependency.manifest.version}`,
                dependencyPath(name, dependencyName),
              ),
            );
          yield dependencyName;
        }
      }
    },
    {
      cycle(path) {
        blockers.push(
          blocker(
            registrationCycleCode,
            `Registration dependency cycle: ${path.join(" -> ")}`,
            path,
          ),
        );
      },
    },
  );
}

function blocker(
  code: ActivationBlocker["code"],
  message: string,
  dependencyPath: ReadonlyArray<string>,
): ActivationBlocker {
  return Object.freeze({ code, message, dependencyPath: Object.freeze([...dependencyPath]) });
}

function assertNoBlockers(blockers: ReadonlyArray<ActivationBlocker>) {
  if (!blockers.length) return;
  const errors = blockers.map(
    (item) =>
      new PlatformError(item.code, item.message, {
        details: {
          outcome: "rejected",
          phase: artifactPlanningPhase,
          dependencyPath: item.dependencyPath,
        },
      }),
  );
  if (errors.length === 1) throw errors[0];
  throw new AggregateError(errors, "Activation is blocked");
}
