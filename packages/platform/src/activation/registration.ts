import type { ErrorSnapshot, Installation, InstallationSnapshot } from "dougong";
import {
  describeArtifact,
  matchesArtifact,
  readArtifactOrigin,
  type Artifact,
  type ArtifactDescriptor,
  type ArtifactOrigin,
} from "../artifacts/artifact.js";
import { PlatformError } from "../errors/platform-error.js";
import { registrationUnavailableCode, selectionSupersededCode } from "../errors/error-codes.js";

type ActiveExecution = Exclude<InstallationSnapshot["status"], "quarantined">;

function committedStatus(installation: Installation | undefined) {
  const status = installation?.status;
  return status === "pending" || status === "removed" ? undefined : status;
}

// Outside installed and quarantined, the Core execution and its committed origin vary together.
type ExecutionProjection =
  | { readonly activeOrigin: undefined; readonly execution: undefined }
  | { readonly activeOrigin: ArtifactOrigin | undefined; readonly execution: ActiveExecution };

// Independently of the execution, the Platform status determines which failure it reports.
type SelectionProgress =
  | { readonly status: "selected"; readonly error: undefined }
  | { readonly status: "failed"; readonly error: ErrorSnapshot }
  | { readonly status: "activating" | "removing"; readonly error: ErrorSnapshot | undefined };

type RegistrationStateSnapshot =
  | {
      readonly status: "installed";
      readonly activeOrigin: ArtifactOrigin;
      readonly execution: ActiveExecution;
      readonly error: undefined;
    }
  | {
      readonly status: "quarantined";
      readonly activeOrigin: ArtifactOrigin | undefined;
      readonly execution: "quarantined";
      readonly error: ErrorSnapshot | undefined;
    }
  | (ExecutionProjection & SelectionProgress);

export type RegistrationStatus = RegistrationStateSnapshot["status"] | "removed";

declare const registrationBrand: unique symbol;

export interface Registration<Reference> {
  readonly [registrationBrand]: true;
  readonly id: string;
  readonly name: string;
  readonly selectedArtifact: Artifact<Reference>;
  readonly selectionRevision: number;
  readonly activeOrigin: ArtifactOrigin | undefined;
  readonly installation: Installation | undefined;
  readonly status: RegistrationStatus;
  readonly error: ErrorSnapshot | undefined;
}

export type RegistrationSnapshot = {
  readonly id: string;
  readonly name: string;
  readonly selectedArtifact: ArtifactDescriptor;
  readonly selectionRevision: number;
} & RegistrationStateSnapshot;

export interface RegistrationPort<Reference> {
  readonly operation: (selection: Selection<Reference>) => "activating" | "removing" | undefined;
}

// Attempts capture this exact revision, including its failure and its cancellation boundary.
export class Selection<Reference> {
  readonly #validity = new AbortController();
  readonly registration: RegistrationRecord<Reference>;
  readonly artifact: Artifact<Reference>;
  readonly revision: number;
  error: ErrorSnapshot | undefined;

  constructor(
    registration: RegistrationRecord<Reference>,
    artifact: Artifact<Reference>,
    revision: number,
  ) {
    this.registration = registration;
    this.artifact = artifact;
    this.revision = revision;
  }

  get action(): "install" | "update" | "reuse" {
    if (matchesArtifact(this.registration.activeOrigin, this.artifact)) return "reuse";
    return this.registration.installation ? "update" : "install";
  }

  get signal() {
    return this.#validity.signal;
  }

  supersede() {
    this.#validity.abort(
      Object.freeze(
        new PlatformError(
          selectionSupersededCode,
          `Selection for '${this.registration.name}' changed during activation`,
        ),
      ),
    );
  }
}

type RegistrationState<Reference> =
  | {
      readonly phase: "selected";
      readonly port: RegistrationPort<Reference>;
      readonly selection: Selection<Reference>;
      readonly installation: Installation | undefined;
    }
  | {
      readonly phase: "removed";
      readonly revision: number;
    };

class RegistrationFacade<Reference> implements Registration<Reference> {
  declare readonly [registrationBrand]: true;
  readonly #record: RegistrationRecord<Reference>;

  constructor(record: RegistrationRecord<Reference>) {
    this.#record = record;
    Object.freeze(this);
  }

  get id() {
    return this.#record.id;
  }
  get name() {
    return this.#record.name;
  }
  get selectedArtifact() {
    return this.#record.selectedArtifact;
  }
  get selectionRevision() {
    return this.#record.selectionRevision;
  }
  get activeOrigin() {
    return this.#record.activeOrigin;
  }
  get installation() {
    return this.#record.installation;
  }
  get status() {
    return this.#record.status;
  }
  get error() {
    return this.#record.error;
  }
}

export class RegistrationRecord<Reference> {
  readonly id: string;
  readonly name: string;
  readonly #platformId: string;
  readonly facade: Registration<Reference>;
  #state: RegistrationState<Reference>;

  constructor(
    platformId: string,
    artifact: Artifact<Reference>,
    port: RegistrationPort<Reference>,
  ) {
    this.#platformId = platformId;
    this.name = artifact.manifest.name;
    this.id = `platform:${encodeURIComponent(platformId)}/${encodeURIComponent(this.name)}`;
    this.#state = {
      phase: "selected",
      selection: new Selection(this, artifact, 1),
      port,
      installation: undefined,
    };
    this.facade = new RegistrationFacade(this);
    Object.freeze(this);
  }

  get selection() {
    return this.#requireSelected().selection;
  }

  get selectedArtifact() {
    return this.selection.artifact;
  }

  get selectionRevision() {
    const state = this.#state;
    return state.phase === "selected" ? state.selection.revision : state.revision;
  }

  // The bound identity drives this Registration only while Core still commits it.
  get installation() {
    const state = this.#state;
    if (state.phase === "selected" && committedStatus(state.installation) !== undefined)
      return state.installation;
    return undefined;
  }

  bindInstallation(installation: Installation) {
    this.#state = { ...this.#requireSelected(), installation };
  }

  get activeOrigin() {
    return readArtifactOrigin(this.installation?.origin, this.#platformId, this.name);
  }

  get error() {
    const state = this.#state;
    return state.phase === "selected" ? state.selection.error : undefined;
  }

  get status(): RegistrationStatus {
    const state = this.#state;
    return state.phase === "removed" ? "removed" : this.#projectState(state).status;
  }

  select(artifact: Artifact<Reference>) {
    const state = this.#requireSelected();
    if (state.selection.artifact === artifact) return;
    this.#state = {
      ...state,
      selection: new Selection(this, artifact, state.selection.revision + 1),
    };
    return state.selection;
  }

  remove() {
    const state = this.#state;
    if (state.phase === "removed") return;
    this.#state = {
      phase: "removed",
      revision: state.selection.revision,
    };
  }

  snapshot(previous?: RegistrationSnapshot): RegistrationSnapshot {
    const state = this.#requireSelected();
    const selectedArtifact = describeArtifact(state.selection.artifact);
    const projection = this.#projectState(state);
    if (
      previous &&
      previous.selectedArtifact === selectedArtifact &&
      previous.selectionRevision === state.selection.revision &&
      previous.activeOrigin === projection.activeOrigin &&
      previous.status === projection.status &&
      previous.execution === projection.execution &&
      previous.error === projection.error
    )
      return previous;
    return Object.freeze({
      id: this.id,
      name: this.name,
      selectedArtifact,
      selectionRevision: state.selection.revision,
      ...projection,
    });
  }

  #projectState(
    state: Extract<RegistrationState<Reference>, { readonly phase: "selected" }>,
  ): RegistrationStateSnapshot {
    const { selection } = state;
    const { error } = selection;
    const execution = committedStatus(state.installation);
    const activeOrigin = this.activeOrigin;
    if (execution === "quarantined")
      return { activeOrigin, execution, status: "quarantined", error };
    const projection =
      execution === undefined
        ? { activeOrigin: undefined, execution }
        : { activeOrigin, execution };
    const operation = state.port.operation(selection);
    if (operation) return { ...projection, status: operation, error };
    if (error) return { ...projection, status: "failed", error };
    if (
      activeOrigin &&
      execution !== undefined &&
      matchesArtifact(activeOrigin, selection.artifact)
    )
      return { activeOrigin, execution, status: "installed", error: undefined };
    return { ...projection, status: "selected", error: undefined };
  }

  #requireSelected() {
    const state = this.#state;
    if (state.phase === "removed")
      throw new PlatformError(
        registrationUnavailableCode,
        `Registration '${this.name}' is removed`,
      );
    return state;
  }
}
