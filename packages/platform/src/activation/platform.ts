import {
  asyncDisposeSymbol,
  disposeSymbol,
  isCancellationReason,
  type AnyPlugin,
  type ApplyResult,
  type ChangeSet,
  type Group,
  type Host,
  type HostSnapshot,
  type Plan,
  type SnapshotView,
} from "dougong";
import {
  batchSnapshotNotifications,
  captureDataArray,
  capturePlainRecord,
  isTrimmedText,
  recordFields,
  SerialQueue,
  SnapshotPublisher,
} from "dougong/advanced";
import type { Authorizer } from "../admission/permissions.js";
import {
  artifactOrigin,
  assertCompatibleManifest,
  type Artifact,
  type ArtifactDescriptor,
} from "../artifacts/artifact.js";
import { ArtifactCatalog, type Catalog } from "../catalog/catalog.js";
import {
  RegistrationRecord,
  type RegistrationPort,
  type Registration,
  type Selection,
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
import { recordActivationFailure } from "./activation-failure.js";
import { authorizeArtifact } from "./authorization.js";
import { createModuleLoader } from "./loading.js";
import { HostObservation } from "./host-observation.js";
import { ActivationOperation } from "./operation.js";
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

export interface Platform<Reference> extends AsyncDisposable {
  readonly id: string;
  readonly apiVersion: string;
  readonly status: PlatformStatus;
  readonly catalog: Catalog<Reference>;
  readonly diagnostics: SnapshotView<PlatformSnapshot>;
  readonly registrations: () => ReadonlyArray<Registration<Reference>>;
  readonly select: <const Artifacts extends ReadonlyArray<Artifact<Reference>>>(
    artifacts: Artifacts,
  ) => Promise<{ readonly [Index in keyof Artifacts]: Registration<Reference> }>;
  readonly preview: (
    registrations: ReadonlyArray<Registration<Reference>>,
    options?: ActivationPreviewOptions<Reference>,
  ) => ActivationPreview;
  readonly activate: (
    registrations: ReadonlyArray<Registration<Reference>>,
    options?: ActivationOptions<Reference>,
  ) => Promise<ApplyResult | undefined>;
  readonly trigger: (
    event: string,
    options?: ActivationOptions<Reference>,
  ) => Promise<ApplyResult | undefined>;
  [Symbol.asyncDispose](): Promise<void>;
}

interface PlatformPorts<Reference> {
  readonly loadModule: ReturnType<typeof createModuleLoader<Reference>>;
  readonly host: Host;
  readonly authorize: Authorizer["authorize"];
  readonly group: Group | undefined;
}

type PlatformState<Reference> =
  | {
      readonly phase: "active";
      readonly ports: PlatformPorts<Reference>;
      readonly cancellation: AbortController;
    }
  | {
      readonly phase: "disposing";
      readonly ports: PlatformPorts<Reference>;
      readonly completion: Promise<void>;
    }
  | { readonly phase: "disposed"; readonly completion: Promise<void> };

function activeSession<Reference>(ports: PlatformPorts<Reference>) {
  return { phase: "active" as const, ports, cancellation: new AbortController() };
}

// Catalog commands share the admission state without retaining the Platform and its observers.
class PlatformSession<Reference> {
  state: PlatformState<Reference>;

  constructor(ports: PlatformPorts<Reference>) {
    this.state = activeSession(ports);
  }

  readonly requireActive = () => {
    if (this.state.phase !== "active")
      throw new PlatformError(platformUnavailableCode, `Platform is ${this.state.phase}`);
    return this.state;
  };

  get ports() {
    if (this.state.phase === "disposed")
      throw new PlatformError(platformUnavailableCode, "Platform is disposed");
    return this.state.ports;
  }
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
  readonly #handles = new WeakMap<Registration<Reference>, RegistrationRecord<Reference>>();
  readonly #queue = new SerialQueue();
  readonly #operations = new Set<ActivationOperation<Reference>>();
  readonly #publisher: SnapshotPublisher<PlatformSnapshot>;
  // Registration callbacks outlive disposal and must not share the constructor's loader and policy bindings.
  readonly #registrationPort: RegistrationPort<Reference> = {
    operation: (selection) => {
      const command = this.#executing;
      if (command?.kind === "disposal") return "removing";
      // The command actually driving Core takes precedence over requests still preparing.
      const executing = command?.operation.statusFor(selection);
      if (executing) return executing;
      for (const operation of this.#operations) {
        const status = operation.statusFor(selection);
        if (status) return status;
      }
      return undefined;
    },
  };
  readonly #hostObservation: HostObservation;
  #hostSnapshot: HostSnapshot | undefined;
  #executing: CoreCommand<Reference> | undefined;
  readonly #session: PlatformSession<Reference>;

  constructor(options: PlatformOptions<Reference>) {
    const { id, apiVersion, host, group, load, authorize, report } =
      capturePlatformOptions(options);
    this.id = id;
    this.apiVersion = apiVersion;
    const ports = Object.freeze({
      host,
      group,
      authorize,
      loadModule: createModuleLoader(load, authorize),
    });
    this.#session = new PlatformSession(ports);
    this.#catalog = new ArtifactCatalog(apiVersion, this.#session.requireActive);
    this.catalog = this.#catalog.facade;
    this.#hostSnapshot = host.diagnostics.get();
    let previous: PlatformSnapshot | undefined;
    this.#publisher = new SnapshotPublisher(() => (previous = this.#snapshot(previous)), report);
    this.#hostObservation = new HostObservation(host.diagnostics, this.#synchronize.bind(this));
    this.diagnostics = diagnosticView(this.#publisher.view, this.#hostObservation);
    Object.freeze(this);
  }

  get status() {
    return this.#session.state.phase;
  }

  // Every operation is a standalone function, like the Host facade, so callers may pass it around.
  readonly registrations: Platform<Reference>["registrations"] = () =>
    Object.freeze([...this.#registrations.values()].map((record) => record.facade));

  readonly select: Platform<Reference>["select"] = async (artifacts) => {
    this.#session.requireActive();
    const captured = this.#captureSelection(artifacts);
    return this.#admit(() => {
      this.#session.requireActive();
      for (const artifact of captured) this.#catalog.assertAvailable(artifact);
      const previousSize = this.#registrations.size;
      const retired: Selection<Reference>[] = [];
      const selected = captured.map((artifact) => {
        let registration = this.#registrations.get(artifact.manifest.name);
        if (registration) {
          const previous = registration.select(artifact);
          if (previous) retired.push(previous);
        } else {
          registration = new RegistrationRecord(this.id, artifact, this.#registrationPort);
          this.#registrations.set(registration.name, registration);
          this.#handles.set(registration.facade, registration);
        }
        return registration.facade;
      });
      if (retired.length || this.#registrations.size !== previousSize)
        this.#publishBeforeCancellation(() => retireSelections(retired));
      return Object.freeze(selected) as {
        readonly [Index in keyof typeof artifacts]: Registration<Reference>;
      };
    });
  };

  readonly preview: Platform<Reference>["preview"] = (registrations, options = {}) => {
    this.#session.requireActive();
    const declaration = capturePlainRecord(options, "Activation preview options", {
      fields: previewOptionFields,
    });
    return new ActivationPlan(
      this.#registrations,
      this.#resolveAll(registrations),
      this.#resolveRemoval(declaration.remove),
    ).preview();
  };

  readonly activate: Platform<Reference>["activate"] = async (registrations, options = {}) => {
    this.#session.requireActive();
    return this.#activate(this.#resolveAll(registrations), options);
  };

  readonly trigger: Platform<Reference>["trigger"] = async (event, options = {}) => {
    this.#session.requireActive();
    if (!isTrimmedText(event))
      throw new TypeError("Activation event must be a non-empty trimmed string");
    return this.#activate(event, options);
  };

  async #activate(
    target: ReadonlyArray<RegistrationRecord<Reference>> | string,
    options: ActivationOptions<Reference>,
  ) {
    const declaration = capturePlainRecord(options, "Activation options", {
      fields: activationOptionFields,
    });
    const signal = declaration.signal;
    const removing = this.#resolveRemoval(declaration.remove);
    signal?.throwIfAborted();
    let admittedOperation: ActivationOperation<Reference> | undefined;
    try {
      const operation = await this.#admit(() => {
        // Resolve an event against the same admitted selections whose revisions the Plan captures.
        const roots =
          typeof target === "string"
            ? [...this.#registrations.values()].filter((registration) =>
                registration.selectedArtifact.manifest.activation.includes(target),
              )
            : target;
        admittedOperation = this.#beginActivation(roots, removing, signal);
        return admittedOperation;
      }, signal);
      const loaded = new Map<Artifact<Reference>, AnyPlugin>();
      for (const selection of operation.plan.selections) {
        operation.signal.throwIfAborted();
        if (selection.action !== "reuse") {
          loaded.set(
            selection.artifact,
            await this.#whileDestinationValid(operation.signal, (signal) =>
              this.#session.ports.loadModule(selection.artifact, signal),
            ),
          );
        }
      }
      return await this.#execute({ kind: "activation", operation }, () =>
        this.#commitActivation(operation, loaded),
      );
    } catch (error) {
      if (!admittedOperation) throw error;
      // A cancellation request cannot replace an independently settled failure.
      if (isCancellationReason(admittedOperation.signal, error)) throw error;
      throw recordActivationFailure(admittedOperation.plan, error);
    } finally {
      if (admittedOperation) this.#finishActivation(admittedOperation);
    }
  }

  readonly [asyncDisposeSymbol] = (): Promise<void> => {
    const state = this.#session.state;
    if (state.phase === "disposed") return state.completion;
    const command = this.#executing;
    if (command?.kind === "disposal" || command?.operation.handedOff)
      return Promise.reject(this.#busy());
    if (state.phase === "disposing") return state.completion;
    const completion: Promise<void> = Promise.all(
      Array.from(this.#operations, (operation) => operation.settled),
    ).then(() => this.#execute(disposalCommand, () => this.#release(completion)));
    this.#session.state = { phase: "disposing", ports: state.ports, completion };
    this.#publishBeforeCancellation(() => state.cancellation.abort());
    return completion;
  };

  #beginActivation(
    roots: ReadonlyArray<RegistrationRecord<Reference>>,
    removing: ReadonlyArray<RegistrationRecord<Reference>>,
    signal: AbortSignal | undefined,
  ) {
    const session = this.#session.requireActive();
    for (const root of [...roots, ...removing]) this.#assertRegistration(root);
    const plan = new ActivationPlan(this.#registrations, roots, removing);
    try {
      if (roots.length) this.#assertPlacement();
      plan.assertValid();
    } catch (error) {
      const failure = recordActivationFailure(plan, error);
      this.#publish();
      throw failure;
    }
    const operation = new ActivationOperation(plan, session.cancellation.signal, signal);
    this.#operations.add(operation);
    try {
      // Disposal must own the operation before a notification can reenter it.
      this.#publish();
      operation.signal.throwIfAborted();
      return operation;
    } catch (error) {
      this.#finishActivation(operation);
      throw error;
    }
  }

  #finishActivation(operation: ActivationOperation<Reference>) {
    this.#operations.delete(operation);
    operation.finish();
    this.#publish();
  }

  async #commitActivation(
    operation: ActivationOperation<Reference>,
    loaded: ReadonlyMap<Artifact<Reference>, AnyPlugin>,
  ): Promise<ApplyResult | undefined> {
    const activation = operation.plan;
    if (activation.selections.size) this.#assertPlacement();
    operation.signal.throwIfAborted();
    activation.assertValid();
    const { host, group, authorize } = this.#session.ports;
    const pending = [...activation.selections].filter((selection) => selection.action !== "reuse");
    const removal = stageRemovals(host, activation.removals);
    if (!pending.length && !removal) {
      this.#commitSelections(activation);
      return undefined;
    }
    const change = removal ?? host.change();
    this.#stageSelections(change, pending, loaded, group);
    const corePlan = await host.plan(change, operation.signal);
    const admission = this.#admission(pending, corePlan);
    await this.#whileDestinationValid(
      operation.signal,
      async (signal) => {
        for (const artifact of admission)
          await authorizeArtifact(authorize, artifact, "activate", signal);
      },
      corePlan,
    );
    const result = await host.apply(corePlan, operation.handoff());
    this.#commitSelections(activation);
    return result;
  }

  #stageSelections(
    change: ChangeSet,
    pending: ReadonlyArray<Selection<Reference>>,
    loaded: ReadonlyMap<Artifact<Reference>, AnyPlugin>,
    group: Group | undefined,
  ) {
    for (const selection of pending) {
      const plugin = loaded.get(selection.artifact);
      if (!plugin)
        throw new PlatformError(
          activationStaleCode,
          `Installation '${selection.registration.id}' changed during loading; activation must be planned again`,
        );
      const declaration = {
        configuration: selection.artifact.configuration,
        origin: artifactOrigin(this.id, selection.artifact),
      };
      const installation = selection.registration.installation;
      if (installation) change.update(installation, { plugin, ...declaration });
      else
        selection.registration.bindInstallation(
          change.install(plugin, {
            id: selection.registration.id,
            ...declaration,
            ...(group ? { group } : {}),
          }),
        );
    }
  }

  // Every Artifact the plan prepares needs admission. A binding change can also restart a
  // committed Artifact whose selected revision was never requested; it is admitted by its origin.
  #admission(
    pending: ReadonlyArray<Selection<Reference>>,
    plan: Plan,
  ): ReadonlyArray<ArtifactDescriptor> {
    const admission = new Map<string, ArtifactDescriptor>(
      pending.map(({ registration, artifact }) => [registration.id, artifact]),
    );
    const preparing = new Set(plan.report.prepareOrder);
    for (const registration of this.#registrations.values()) {
      if (
        !preparing.has(registration.id) ||
        admission.has(registration.id) ||
        !registration.installation
      )
        continue;
      const origin = registration.activeOrigin;
      if (!origin)
        throw new PlatformError(
          artifactIdentityCode,
          `Cannot authorize restart of '${registration.id}' without its committed Artifact origin`,
        );
      assertCompatibleManifest(this.apiVersion, origin.manifest);
      admission.set(registration.id, origin);
    }
    return [...admission.values()];
  }

  async #whileDestinationValid<T>(
    caller: AbortSignal,
    prepare: (signal: AbortSignal) => Promise<T>,
    plan?: Plan,
  ) {
    const { host } = this.#session.ports;
    const expectedRevision = plan?.report.baseStateRevision;
    const invalidated = new AbortController();
    const signal = AbortSignal.any([caller, invalidated.signal]);
    const check = () => {
      const failure = this.#placementFailure();
      if (failure) {
        invalidated.abort(failure);
        return;
      }
      const stateRevision = host.stateRevision;
      if (expectedRevision !== undefined && stateRevision !== expectedRevision)
        invalidated.abort(
          new PlatformError(activationStaleCode, "Host changed during activation admission", {
            details: {
              outcome: "rejected",
              phase: admissionPhase,
              expectedRevision,
              stateRevision,
            },
          }),
        );
    };
    // Loading survives unrelated commits. Final admission also needs the exact revision of its Core Plan.
    const observation = new HostObservation(host.diagnostics, check);
    try {
      check();
      signal.throwIfAborted();
      const result = await prepare(signal);
      signal.throwIfAborted();
      return result;
    } finally {
      observation.close();
    }
  }

  async #release(completion: Promise<void>) {
    const ports = this.#session.ports;
    const selections = Array.from(this.#registrations.values(), (record) => record.selection);
    try {
      const change = stageRemovals(ports.host, selections);
      if (change) await ports.host.apply(await ports.host.plan(change));
    } catch (error) {
      this.#session.state = activeSession(ports);
      this.#publish();
      throw error;
    }
    this.#commitRemovals(selections);
    this.#catalog.clear();
    this.#session.state = { phase: "disposed", completion };
    this.#hostSnapshot = undefined;
    try {
      batchSnapshotNotifications(() => {
        // Foreign withdrawal can synchronously read both the boundary and its snapshot.
        this.#publisher.invalidate();
        retireSelections(selections);
        this.#hostObservation.close();
      });
    } finally {
      this.#publisher[disposeSymbol]();
    }
  }

  #commitSelections(plan: ActivationPlan<Reference>) {
    for (const selection of plan.selections) selection.error = undefined;
    if (plan.removals.size) {
      this.#commitRemovals(plan.removals);
      this.#publishBeforeCancellation(() => retireSelections(plan.removals));
    }
  }

  #commitRemovals(selections: Iterable<Selection<Reference>>) {
    for (const { registration } of selections) {
      this.#registrations.delete(registration.name);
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

  #resolveRemoval(registrations: ReadonlyArray<Registration<Reference>> | undefined) {
    if (registrations === undefined) return [];
    return this.#resolveAll(registrations, "Removed registrations");
  }

  #captureSelection(artifacts: ReadonlyArray<Artifact<Reference>>) {
    const captured = captureDataArray(artifacts, "Selection artifacts");
    const names = new Set<string>();
    for (const artifact of captured) {
      this.#catalog.assertAvailable(artifact);
      const name = artifact.manifest.name;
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

  #assertPlacement() {
    const failure = this.#placementFailure();
    if (failure) throw failure;
  }

  #placementFailure() {
    const { host, group } = this.#session.ports;
    if (host.status === "quarantined")
      return new PlatformError(platformUnavailableCode, "Activation Host is quarantined", {
        details: { outcome: "rejected", phase: admissionPhase, stateRevision: host.stateRevision },
      });
    if (group && host.group(group.id) !== group)
      return new PlatformError(platformUnavailableCode, "Platform Group has been removed", {
        details: { outcome: "rejected", phase: admissionPhase },
      });
    return undefined;
  }

  // A callback inside planning, admission, setup or cleanup cannot await a command queued behind itself.
  #admit<T>(command: () => T, signal?: AbortSignal) {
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
    return this.#queue.run(
      async () => {
        this.#executing = command;
        try {
          this.#publish();
          return await run();
        } finally {
          this.#executing = undefined;
          this.#publish();
        }
      },
      command.kind === "activation" ? command.operation.signal : undefined,
    );
  }

  #publish() {
    if (this.#session.state.phase === "disposed") return;
    this.#publisher.invalidate();
  }

  #synchronize() {
    if (this.#session.state.phase === "disposed") return;
    const snapshot = this.#session.ports.host.diagnostics.get();
    if (snapshot === this.#hostSnapshot) return;
    this.#hostSnapshot = snapshot;
    this.#publish();
  }

  #snapshot(previous?: PlatformSnapshot): PlatformSnapshot {
    return projectPlatformSnapshot(
      {
        id: this.id,
        apiVersion: this.apiVersion,
        status: this.status,
        registrations: this.#registrations,
      },
      previous,
    );
  }
}

function stageRemovals<Reference>(host: Host, selections: Iterable<Selection<Reference>>) {
  let change: ChangeSet | undefined;
  for (const { registration } of selections) {
    const installation = registration.installation;
    if (!installation) continue;
    change ??= host.change();
    change.remove(installation);
  }
  return change;
}

function retireSelections<Reference>(selections: Iterable<Selection<Reference>>) {
  for (const selection of selections) selection.supersede();
}

export function createPlatform<Reference>(
  options: PlatformOptions<Reference>,
): Platform<Reference> {
  return new DeliveryPlatform(options);
}
