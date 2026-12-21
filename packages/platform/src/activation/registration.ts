import {
  RecordedFailure,
  type ErrorSnapshot,
  type Installation,
  type InstallationSnapshot,
} from 'dougong';
import {
  matchesArtifact,
  readArtifactOrigin,
  type Artifact,
  type ArtifactOrigin,
} from '../artifacts/artifact.js';
import { PlatformError } from '../errors/platform-error.js';
import { activationFailedCode, registrationUnavailableCode } from '../errors/error-codes.js';
import { createModuleLoader } from './loading.js';

type ActiveExecution = Exclude<InstallationSnapshot['status'], 'quarantined'>;

function committedStatus(installation: Installation | undefined) {
  const status = installation?.status;
  return status === 'pending' || status === 'removed' ? undefined : status;
}

// Outside installed and quarantined, the Core execution and its committed origin vary together.
type ExecutionProjection =
  | { readonly activeOrigin: undefined; readonly execution: undefined }
  | { readonly activeOrigin: ArtifactOrigin | undefined; readonly execution: ActiveExecution };

// Independently of the execution, the Platform status determines which failure it reports.
type SelectionProgress =
  | { readonly status: 'selected'; readonly error: undefined }
  | { readonly status: 'failed'; readonly error: ErrorSnapshot }
  | { readonly status: 'activating' | 'removing'; readonly error: ErrorSnapshot | undefined };

type RegistrationStateSnapshot =
  | {
      readonly status: 'installed';
      readonly activeOrigin: ArtifactOrigin;
      readonly execution: ActiveExecution;
      readonly error: undefined;
    }
  | {
      readonly status: 'quarantined';
      readonly activeOrigin: ArtifactOrigin | undefined;
      readonly execution: 'quarantined';
      readonly error: ErrorSnapshot | undefined;
    }
  | (ExecutionProjection & SelectionProgress);

export type { Registration };

export type RegistrationSnapshot = {
  readonly id: string;
  readonly name: string;
  readonly selectedOrigin: ArtifactOrigin;
  readonly selectionRevision: number;
} & RegistrationStateSnapshot;

export interface RegistrationPort<Reference> {
  readonly boundNames: WeakMap<Installation, string>;
  readonly operation: (selection: Selection<Reference>) => 'activating' | 'removing' | undefined;
}

// Attempts capture this exact revision and its failure. Reselection supersedes the attempts
// that captured the previous revision.
export class Selection<Reference> {
  readonly registration: RegistrationRecord<Reference>;
  readonly artifact: Artifact<Reference>;
  readonly load: ReturnType<typeof createModuleLoader<Reference>>;
  readonly revision: number;
  #error: ErrorSnapshot | undefined;

  constructor(
    registration: RegistrationRecord<Reference>,
    artifact: Artifact<Reference>,
    revision: number,
  ) {
    this.registration = registration;
    this.artifact = artifact;
    this.load = createModuleLoader(artifact);
    this.revision = revision;
  }

  get error() {
    return this.#error;
  }

  static recordSuccess<Reference>(selections: ReadonlySet<Selection<Reference>>) {
    for (const selection of selections) selection.#error = undefined;
  }

  // Only the selections still awaiting a change share the failure of this attempt.
  static recordFailure<Reference>(pending: readonly Selection<Reference>[], error: unknown) {
    const failure = Error.isError(error)
      ? error
      : new PlatformError(activationFailedCode, 'Activation failed with a non-Error value', {
          cause: error,
        });
    if (pending.length) {
      const recorded = RecordedFailure.capture(failure);
      for (const selection of pending) selection.#error = recorded;
    }
    return failure;
  }

  get action(): 'install' | 'update' | 'reuse' {
    if (matchesArtifact(this.registration.activeOrigin, this.artifact.origin)) return 'reuse';
    return this.registration.installation ? 'update' : 'install';
  }
}

interface SelectedRegistration<Reference> {
  readonly port: RegistrationPort<Reference>;
  selection: Selection<Reference>;
  installation?: Installation;
  snapshot?: RegistrationSnapshot;
}

class Registration<Reference> {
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
  get installation() {
    return this.#record.installation;
  }
  get snapshot() {
    return this.#record.snapshot;
  }
}

export class RegistrationRecord<Reference> {
  readonly id: string;
  readonly name: string;
  readonly #platformId: string;
  readonly facade: Registration<Reference>;
  #state: SelectedRegistration<Reference> | undefined;

  constructor(
    platformId: string,
    artifact: Artifact<Reference>,
    port: RegistrationPort<Reference>,
  ) {
    this.#platformId = platformId;
    this.name = artifact.origin.manifest.name;
    this.id = `platform:${encodeURIComponent(platformId)}/${encodeURIComponent(this.name)}`;
    this.#state = {
      selection: new Selection(this, artifact, 1),
      port,
    };
    this.facade = new Registration(this);
    Object.freeze(this);
  }

  get selection() {
    return this.#requireSelected().selection;
  }

  get selectedArtifact() {
    return this.selection.artifact;
  }

  // The bound identity drives this Registration only while Core still commits it.
  get installation() {
    const bound = this.#state?.installation;
    return committedStatus(bound) === undefined ? undefined : bound;
  }

  bindInstallation(installation: Installation) {
    const state = this.#requireSelected();
    state.installation = installation;
    state.port.boundNames.set(installation, this.name);
  }

  get activeOrigin() {
    // Core clears the origin when an identity leaves the committed graph.
    const origin = this.#state?.installation?.origin;
    const selected = this.#state?.selection.artifact.origin;
    return origin === selected ? selected : readArtifactOrigin(origin, this.#platformId, this.name);
  }

  select(artifact: Artifact<Reference>) {
    const state = this.#requireSelected();
    const previous = state.selection;
    if (previous.artifact === artifact) return;
    state.selection = new Selection(this, artifact, previous.revision + 1);
    return previous;
  }

  remove() {
    this.#state = undefined;
  }

  get snapshot(): RegistrationSnapshot | undefined {
    const state = this.#state;
    if (!state) return undefined;
    const previous = state.snapshot;
    const selectedOrigin = state.selection.artifact.origin;
    const projection = this.#projectState(state);
    if (
      previous
      && previous.selectionRevision === state.selection.revision
      && previous.activeOrigin === projection.activeOrigin
      && previous.status === projection.status
      && previous.execution === projection.execution
      && previous.error === projection.error
    )
      return previous;
    return (state.snapshot = Object.freeze({
      id: this.id,
      name: this.name,
      selectedOrigin,
      selectionRevision: state.selection.revision,
      ...projection,
    }));
  }

  #projectState(state: SelectedRegistration<Reference>): RegistrationStateSnapshot {
    const { selection } = state;
    const { error } = selection;
    const execution = committedStatus(state.installation);
    const activeOrigin = this.activeOrigin;
    if (execution === 'quarantined')
      return { activeOrigin, execution, status: 'quarantined', error };
    const projection =
      execution === undefined
        ? { activeOrigin: undefined, execution }
        : { activeOrigin, execution };
    const operation = state.port.operation(selection);
    if (operation) return { ...projection, status: operation, error };
    if (error) return { ...projection, status: 'failed', error };
    if (
      activeOrigin
      && execution !== undefined
      && matchesArtifact(activeOrigin, selection.artifact.origin)
    )
      return { activeOrigin, execution, status: 'installed', error: undefined };
    return { ...projection, status: 'selected', error: undefined };
  }

  #requireSelected() {
    const state = this.#state;
    if (!state)
      throw new PlatformError(
        registrationUnavailableCode,
        `Registration '${this.name}' is removed`,
      );
    return state;
  }
}
