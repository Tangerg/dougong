import {
  createCancellation,
  type AnyPlugin,
  type ApplyResult,
  type CancellationSignal,
  type CancellationSource,
  type ChangeSet,
  type Group,
  type Host,
  type Installation,
  type PlanReport,
  type SnapshotView,
} from "dougong";
import {
  batchSnapshotNotifications,
  captureDataArray,
  capturePlainRecord,
  freezeAbortReason,
  isTrimmedText,
  recordFields,
  SerialQueue,
  SnapshotPublisher,
} from "dougong/advanced";
import {
  assertCompatibleManifest,
  readArtifactOrigin,
  type Artifact,
  type ArtifactOrigin,
} from "../artifacts/artifact.js";
import { ArtifactCatalog, type Catalog } from "../catalog/catalog.js";
import {
  RegistrationRecord,
  Selection,
  type RegistrationPort,
  type Registration,
} from "./registration.js";
import { PlatformError, admissionPhase } from "../errors/platform-error.js";
import {
  artifactIdentityCode,
  platformBusyCode,
  platformUnavailableCode,
  registrationForeignCode,
  registrationUnavailableCode,
  activationStaleCode,
} from "../errors/error-codes.js";
import { authorizeArtifact } from "./authorization.js";
import { HostObservation } from "./host-observation.js";
import { type ActivationOperation, PendingActivations } from "./operation.js";
import {
  ActivationPlan,
  type ActivationOptions,
  type ActivationPreviewOptions,
  type ActivationPreview,
} from "./plan.js";
import {
  diagnosticView,
  projectPlatformSnapshot,
  type PlatformSnapshot,
  type PlatformStatus,
} from "./platform-diagnostics.js";
import { capturePlatformOptions, type PlatformOptions } from "./platform-options.js";

type ActivationTarget<Reference> = string | ReadonlyArray<Registration<Reference>>;

export interface Platform<Reference> extends AsyncDisposable {
  readonly id: string;
  readonly apiVersion: string;
  readonly status: PlatformStatus;
  readonly catalog: Catalog<Reference>;
  readonly diagnostics: SnapshotView<PlatformSnapshot>;
  readonly sessionSignal: () => CancellationSignal;
  readonly registrations: () => ReadonlyArray<Registration<Reference>>;
  readonly select: <const Artifacts extends ReadonlyArray<Artifact<Reference>>>(
    artifacts: Artifacts,
  ) => Promise<{ readonly [Index in keyof Artifacts]: Registration<Reference> }>;
  readonly preview: (
    target: ActivationTarget<Reference>,
    options?: ActivationPreviewOptions<Reference>,
  ) => ActivationPreview;
  readonly activate: (
    target: ActivationTarget<Reference>,
    options?: ActivationOptions<Reference>,
  ) => Promise<ApplyResult | undefined>;
  [Symbol.asyncDispose](): Promise<void>;
}

type PlatformState =
  | { readonly phase: "active"; readonly cancellation: CancellationSource }
  | { readonly phase: "disposing" | "disposed" };

function activeSession() {
  return { phase: "active" as const, cancellation: createCancellation() };
}

// The Catalog shares admission with the Platform. Retaining it must not retain the Host or loader.
class PlatformSession {
  state: PlatformState = activeSession();

  readonly requireActive = () => {
    if (this.state.phase !== "active")
      throw new PlatformError(platformUnavailableCode, `Platform is ${this.state.phase}`);
    return this.state;
  };
}

// The one command driving Core; callbacks inside it cannot queue another command behind it.
type CoreCommand<Reference> =
  | { readonly kind: "activation"; readonly operation: ActivationOperation<Reference> }
  | { readonly kind: "disposal" };

const disposalCommand = Object.freeze({ kind: "disposal" } as const);

const activationOptionFields = recordFields<ActivationOptions<unknown>>()("signal", "remove");
const previewOptionFields = recordFields<ActivationPreviewOptions<unknown>>()("remove");

class DeliveryPlatform<Reference> implements Platform<Reference> {
  readonly id: string;
  readonly apiVersion: string;
  readonly catalog: Catalog<Reference>;
  readonly diagnostics: SnapshotView<PlatformSnapshot>;
  readonly #catalog: ArtifactCatalog<Reference>;
  readonly #registrations = new Map<string, RegistrationRecord<Reference>>();
  #members: ReadonlyArray<Registration<Reference>> | undefined;
  readonly #handles = new WeakMap<Registration<Reference>, RegistrationRecord<Reference>>();
  readonly #queue = new SerialQueue();
  readonly #operations = new PendingActivations<Reference>();
  readonly #publisher: SnapshotPublisher<PlatformSnapshot>;
  #changedRegistrations: Set<string> | undefined;
  // Registration callbacks outlive disposal and must not share the constructor's loader and policy bindings.
  readonly #registrationPort: RegistrationPort<Reference> = {
    // A native Installation can reuse an ID after removal. Only the exact bound handle is ours.
    boundNames: new WeakMap(),
    operation: (selection) => {
      const command = this.#executing;
      if (command?.kind === "disposal") return "removing";
      // The command actually driving Core takes precedence over requests still preparing.
      return command?.operation.statusFor(selection) ?? this.#operations.statusFor(selection);
    },
  };
  readonly #hostObservation: HostObservation;
  readonly #placement = createCancellation();
  #executing: CoreCommand<Reference> | undefined;
  #lastValidatedCommit: number | undefined;
  readonly #session = new PlatformSession();
  #ports: ReturnType<typeof capturePlatformOptions<Reference>> | undefined;
  // A rejected receipt can carry arbitrary application objects, including the Host.
  #disposal: Promise<void> | undefined;

  constructor(options: PlatformOptions<Reference>) {
    this.#ports = capturePlatformOptions(options);
    const { id, apiVersion, host } = this.#ports;
    this.id = id;
    this.apiVersion = apiVersion;
    this.#catalog = new ArtifactCatalog(id, apiVersion, this.#session.requireActive);
    this.catalog = this.#catalog.facade;
    this.#publisher = new SnapshotPublisher<PlatformSnapshot>(
      (previous) => this.#snapshot(previous),
      host.reportError,
    );
    this.#hostObservation = new HostObservation(host, () => {
      if (this.status === "disposed") return;
      this.#publishBeforeCancellation(() => this.#placementSignal());
    });
    this.diagnostics = diagnosticView(this.#publisher.view, this.#hostObservation);
    Object.freeze(this);
  }

  get #delivery() {
    if (!this.#ports) throw new PlatformError(platformUnavailableCode, "Platform is disposed");
    return this.#ports;
  }

  get status() {
    return this.#session.state.phase;
  }

  // Every operation is a standalone function, like the Host facade, so callers may pass it around.
  readonly sessionSignal = () => this.#session.requireActive().cancellation.signal;

  readonly registrations: Platform<Reference>["registrations"] = () =>
    (this.#members ??= Object.freeze(
      Array.from(this.#registrations.values(), (record) => record.facade),
    ));

  readonly select: Platform<Reference>["select"] = async (artifacts) => {
    this.#session.requireActive();
    const captured = this.#captureSelection(artifacts);
    return this.#admit(() => {
      this.#session.requireActive();
      for (const artifact of captured) this.#catalog.assertAvailable(artifact);
      const previousSize = this.#registrations.size;
      const retired: Selection<Reference>[] = [];
      const selected = captured.map((artifact) => {
        let registration = this.#registrations.get(artifact.origin.manifest.name);
        if (registration) {
          const previous = registration.select(artifact);
          if (previous) retired.push(previous);
        } else {
          registration = new RegistrationRecord(this.id, artifact, this.#registrationPort);
          this.#registrations.set(registration.name, registration);
          this.#members = undefined;
          this.#handles.set(registration.facade, registration);
        }
        return registration.facade;
      });
      if (retired.length || this.#registrations.size !== previousSize)
        this.#publishBeforeCancellation(() => this.#operations.supersede(retired));
      return Object.freeze(selected) as {
        readonly [Index in keyof typeof artifacts]: Registration<Reference>;
      };
    });
  };

  readonly preview: Platform<Reference>["preview"] = (target, options = {}) => {
    this.#session.requireActive();
    const declaration = capturePlainRecord(options, "Activation preview options", {
      fields: previewOptionFields,
    });
    const roots = this.#captureRoots(target);
    return new ActivationPlan(
      this.#registrations,
      roots(),
      this.#resolveRemoval(declaration.remove),
    ).preview(this.#committedGraph());
  };

  readonly activate: Platform<Reference>["activate"] = async (target, options = {}) => {
    this.#session.requireActive();
    const roots = this.#captureRoots(target);
    const declaration = capturePlainRecord(options, "Activation options", {
      fields: activationOptionFields,
    });
    const signal = declaration.signal;
    const removing = this.#resolveRemoval(declaration.remove);
    const operation = await this.#admit(
      () => this.#beginActivation(roots(), removing, signal),
      signal,
    );
    try {
      const { load, authorize } = this.#delivery;
      const loaded = new Map(
        await waitForAll(
          operation.plan.pendingSelections(),
          [operation.signal, this.#placement.signal],
          async (selection, signal) =>
            [selection, await selection.load(load, authorize, signal)] as const,
        ),
      );
      const result = await this.#execute({ kind: "activation", operation }, () =>
        this.#commitActivation(operation, loaded),
      );
      Selection.recordSuccess(operation.plan.selections);
      return result;
    } catch (error) {
      if (operation.isCancellation(error)) throw error;
      throw Selection.recordFailure(operation.plan.pendingSelections(), error);
    } finally {
      this.#finishActivation(operation);
    }
  };

  readonly [Symbol.asyncDispose] = (): Promise<void> => {
    const command = this.#executing;
    if (
      this.status !== "disposed" &&
      (command?.kind === "disposal" || command?.operation.handedOff)
    )
      return Promise.reject(this.#busy());
    if (this.#disposal) return this.#disposal;
    const { cancellation } = this.#session.requireActive();
    this.#disposal = this.#operations
      .join()
      .then(() => this.#execute(disposalCommand, () => this.#release()));
    this.#session.state = { phase: "disposing" };
    this.#publishBeforeCancellation(() => cancellation.abort());
    return this.#disposal;
  };

  #beginActivation(
    roots: ReadonlyArray<RegistrationRecord<Reference>>,
    removing: ReadonlyArray<RegistrationRecord<Reference>>,
    signal: CancellationSignal | undefined,
  ) {
    const session = this.sessionSignal();
    for (const root of [...roots, ...removing]) this.#assertRegistration(root);
    const plan = new ActivationPlan(this.#registrations, roots, removing);
    try {
      if (roots.length) this.#placementSignal().throwIfAborted();
      plan.assertValid(this.#committedGraph());
    } catch (error) {
      const failure = Selection.recordFailure(plan.pendingSelections(), error);
      this.#publish(plan);
      throw failure;
    }
    const operation = this.#operations.start(plan, session, signal);
    try {
      // Disposal must own the operation before a notification can reenter it.
      this.#publish(plan);
      operation.signal.throwIfAborted();
      return operation;
    } catch (error) {
      this.#finishActivation(operation);
      throw error;
    }
  }

  #finishActivation(operation: ActivationOperation<Reference>) {
    this.#operations.finish(operation);
    this.#publish(operation.plan);
  }

  async #commitActivation(
    operation: ActivationOperation<Reference>,
    loaded: ReadonlyMap<Selection<Reference>, AnyPlugin>,
  ): Promise<ApplyResult | undefined> {
    const activation = operation.plan;
    if (activation.selections.size) this.#placementSignal().throwIfAborted();
    operation.signal.throwIfAborted();
    activation.assertValid(this.#committedGraph());
    const { host, group, authorize } = this.#delivery;
    const pending = activation.pendingSelections();
    const removal = stageRemovals(host.change, activation.removals);
    if (!pending.length && !removal) {
      this.#recordCommit(activation, host.stateRevision);
      return undefined;
    }
    const change = removal ?? host.change();
    const additions = this.#stageSelections(change, pending, loaded, group);
    const corePlan = await host.plan(change, operation.signal);
    const validity = [operation.signal, corePlan.revisionSignal];
    // Resolve committed handles only while the Plan still describes the Host.
    for (const signal of validity) signal.throwIfAborted();
    await waitForAll(
      this.#admission(additions, corePlan.report.candidates.installations),
      validity,
      (origin, admissionSignal) =>
        authorizeArtifact(authorize, origin, "activate", admissionSignal),
    );
    const result = await host.apply(corePlan, operation.handoff());
    this.#recordCommit(activation, result.stateRevision);
    return result;
  }

  #stageSelections(
    change: ChangeSet,
    pending: ReadonlyArray<Selection<Reference>>,
    loaded: ReadonlyMap<Selection<Reference>, AnyPlugin>,
    group: Group | undefined,
  ) {
    const additions = new Map<string, Installation>();
    for (const selection of pending) {
      const plugin = loaded.get(selection);
      if (!plugin)
        throw new PlatformError(
          activationStaleCode,
          `Installation '${selection.registration.id}' changed during loading; activation must be planned again`,
        );
      const declaration = {
        plugin,
        configuration: selection.artifact.configuration,
        origin: selection.artifact.origin,
      };
      const { registration } = selection;
      const installation = registration.installation;
      if (installation) change.replace(installation, declaration);
      else {
        const added = change.install(registration.id, declaration, group);
        registration.bindInstallation(added);
        additions.set(added.id, added);
      }
    }
    return additions;
  }

  #admission(
    additions: ReadonlyMap<string, Installation>,
    candidates: PlanReport["candidates"]["installations"],
  ): ArtifactOrigin[] {
    const { host } = this.#delivery;
    const origins: ArtifactOrigin[] = [];
    for (const candidate of candidates) {
      const installation = additions.get(candidate.id) ?? host.installation(candidate.id);
      const name = installation && this.#registrationPort.boundNames.get(installation);
      if (name === undefined) continue;
      const origin = readArtifactOrigin(candidate.origin, this.id, name);
      if (!origin)
        throw new PlatformError(
          artifactIdentityCode,
          `Cannot authorize '${candidate.id}' without its planned Artifact origin`,
        );
      assertCompatibleManifest(this.apiVersion, origin.manifest);
      origins.push(origin);
    }
    return origins;
  }

  async #release() {
    const ports = this.#delivery;
    const selections = Array.from(this.#registrations.values(), (record) => record.selection);
    try {
      const change = stageRemovals(ports.host.change, selections);
      if (change) await ports.host.apply(await ports.host.plan(change));
    } catch (error) {
      this.#disposal = undefined;
      this.#session.state = activeSession();
      this.#publish();
      throw error;
    }
    this.#commitRemovals(selections);
    this.#catalog.clear();
    this.#session.state = { phase: "disposed" };
    this.#ports = undefined;
    try {
      batchSnapshotNotifications(() => {
        // Foreign withdrawal can synchronously read both the boundary and its snapshot.
        this.#publisher.invalidate();
        this.#hostObservation.close();
      });
    } finally {
      this.#publisher[Symbol.dispose]();
    }
  }

  #committedGraph() {
    const revision = this.#delivery.host.stateRevision;
    return { revision, validated: revision === this.#lastValidatedCommit };
  }

  #recordCommit(plan: ActivationPlan<Reference>, revision: number) {
    // The receipt identifies the graph we checked, even if another Host command has since committed.
    this.#lastValidatedCommit = revision;
    if (plan.removals.size) {
      this.#commitRemovals(plan.removals);
      this.#publishBeforeCancellation(() => this.#operations.supersede(plan.removals));
    }
  }

  #commitRemovals(selections: Iterable<Selection<Reference>>) {
    for (const { registration } of selections) {
      this.#registrations.delete(registration.name);
      this.#members = undefined;
      registration.remove();
    }
  }

  #publishBeforeCancellation(cancel: () => void) {
    // Abort dispatch can synchronously read both the live owner and its diagnostic projection.
    batchSnapshotNotifications(() => {
      this.#publish();
      cancel();
    });
  }

  // Handles are captured on submission. An event matches the selections present when planning begins.
  #captureRoots(target: ActivationTarget<Reference>) {
    if (typeof target === "string") {
      if (!isTrimmedText(target))
        throw new TypeError("Activation event must be a non-empty trimmed string");
      return () =>
        [...this.#registrations.values()].filter((registration) =>
          registration.selectedArtifact.origin.manifest.activation.includes(target),
        );
    }
    const roots = this.#resolveAll(target);
    return () => roots;
  }

  #resolveRemoval(registrations: ReadonlyArray<Registration<Reference>> | undefined) {
    if (registrations === undefined) return [];
    return this.#resolveAll(registrations, "Removed registrations");
  }

  #captureSelection(artifacts: ReadonlyArray<Artifact<Reference>>) {
    const captured = captureDataArray(artifacts, "Selection artifacts");
    const names = new Set<string>();
    for (const artifact of captured) {
      this.#catalog.assertAvailable(artifact);
      const name = artifact.origin.manifest.name;
      if (names.has(name)) throw new TypeError(`Duplicate selected Registration '${name}'`);
      names.add(name);
    }
    return captured;
  }

  #resolveAll(
    registrations: ReadonlyArray<Registration<Reference>>,
    label = "Activation registrations",
  ) {
    // Calling a method supplied by the input could hand its owner the internal record returned by this callback.
    const resolved = captureDataArray(registrations, label).map((registration) => {
      const record = this.#handles.get(registration);
      if (!record)
        throw new PlatformError(
          registrationForeignCode,
          "Registration belongs to a different Platform",
        );
      this.#assertRegistration(record);
      return record;
    });
    return [...new Set(resolved)];
  }

  #assertRegistration(registration: RegistrationRecord<Reference>) {
    if (this.#registrations.get(registration.name) !== registration)
      throw new PlatformError(
        registrationUnavailableCode,
        `Registration '${registration.name}' is not selected in this Platform`,
      );
  }

  #placementSignal(): CancellationSignal {
    const { signal } = this.#placement;
    if (signal.aborted) return signal;
    const { host, group } = this.#delivery;
    // Quarantine and removal of this exact Group are permanent for this destination.
    let failure: PlatformError | undefined;
    if (host.status === "quarantined")
      failure = new PlatformError(platformUnavailableCode, "Activation Host is quarantined", {
        details: { outcome: "rejected", phase: admissionPhase, stateRevision: host.stateRevision },
      });
    else if (group && host.group(group.id) !== group)
      failure = new PlatformError(platformUnavailableCode, "Platform Group has been removed", {
        details: { outcome: "rejected", phase: admissionPhase },
      });
    if (failure) this.#placement.abort(freezeAbortReason(failure));
    return signal;
  }

  // A callback inside planning, admission, setup or cleanup cannot await a command queued behind itself.
  #admit<T>(command: () => T, signal?: CancellationSignal) {
    return this.#executing
      ? Promise.reject<Awaited<T>>(this.#busy())
      : this.#queue.run(command, signal);
  }

  #busy() {
    return new PlatformError(platformBusyCode, "Platform is executing a Core command", {
      details: { outcome: "rejected" },
    });
  }

  #execute<T>(command: CoreCommand<Reference>, run: () => Promise<T>) {
    const operation = command.kind === "activation" ? command.operation : undefined;
    return this.#queue.run(async () => {
      // A sole activation already owns the visible progress of every selection it affects.
      // The queue admits no other operations while this command runs.
      const changesPriority = !operation || this.#operations.concurrent;
      this.#executing = command;
      try {
        if (changesPriority) this.#publish(operation?.plan);
        return await run();
      } finally {
        this.#executing = undefined;
        if (changesPriority) this.#publish(operation?.plan);
      }
    }, operation?.signal);
  }

  #publish(plan?: ActivationPlan<Reference>) {
    if (this.status === "disposed") return;
    // An unread Host or registry change still requires a full projection.
    if (!plan || plan.selections.size + plan.removals.size >= this.#registrations.size)
      this.#changedRegistrations = undefined;
    else if (this.#changedRegistrations) {
      for (const { registration } of plan.affected())
        this.#changedRegistrations.add(registration.name);
    }
    this.#publisher.invalidate();
  }

  #snapshot(previous?: PlatformSnapshot): PlatformSnapshot {
    const snapshot = projectPlatformSnapshot(
      {
        id: this.id,
        apiVersion: this.apiVersion,
        status: this.status,
        registrations: this.#registrations,
      },
      previous,
      this.#changedRegistrations,
    );
    (this.#changedRegistrations ??= new Set()).clear();
    return snapshot;
  }
}

// Only this activation's waits share cancellation. Other waiters can still own the same load.
async function waitForAll<Item, Result>(
  items: ReadonlyArray<Item>,
  parents: readonly CancellationSignal[],
  wait: (item: Item, signal: CancellationSignal) => Promise<Result>,
): Promise<Result[]> {
  if (items.length === 0) return [];
  const cancellation = createCancellation(...parents);
  try {
    cancellation.signal.throwIfAborted();
    const results = await Promise.all(
      items.map(async (item) => {
        try {
          return await wait(item, cancellation.signal);
        } catch (error) {
          cancellation.abort(error);
          throw error;
        }
      }),
    );
    cancellation.signal.throwIfAborted();
    return results;
  } finally {
    cancellation[Symbol.dispose]();
  }
}

function stageRemovals<Reference>(
  createChange: Host["change"],
  selections: Iterable<Selection<Reference>>,
) {
  let change: ChangeSet | undefined;
  for (const { registration } of selections) {
    const installation = registration.installation;
    if (!installation) continue;
    change ??= createChange();
    change.remove(installation);
  }
  return change;
}

export function createPlatform<Reference>(
  options: PlatformOptions<Reference>,
): Platform<Reference> {
  return new DeliveryPlatform(options);
}
