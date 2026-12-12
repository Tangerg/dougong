import {
  asyncDisposeSymbol,
  disposeSymbol,
  isCancellationReason,
  type AnyPlugin,
  type ApplyResult,
  type ChangeSet,
  type Group,
  type Host,
  type PlanReport,
  type SnapshotView,
} from "dougong";
import {
  batchSnapshotNotifications,
  captureDataArray,
  capturePlainRecord,
  freezeAbortReason,
  isTrimmedText,
  onAbort,
  recordFields,
  SerialQueue,
  SnapshotPublisher,
} from "dougong/advanced";
import type { Authorizer } from "../admission/permissions.js";
import {
  assertCompatibleManifest,
  readArtifactOrigin,
  type Artifact,
  type ArtifactOrigin,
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

type ActivationTarget<Reference> = string | ReadonlyArray<Registration<Reference>>;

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
    target: ActivationTarget<Reference>,
    options?: ActivationPreviewOptions<Reference>,
  ) => ActivationPreview;
  readonly activate: (
    target: ActivationTarget<Reference>,
    options?: ActivationOptions<Reference>,
  ) => Promise<ApplyResult | undefined>;
  [Symbol.asyncDispose](): Promise<void>;
}

interface PlatformPorts<Reference> {
  readonly loadModule: ReturnType<typeof createModuleLoader<Reference>>;
  readonly host: Host;
  readonly authorize: Authorizer;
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
  #members: ReadonlyArray<Registration<Reference>> | undefined;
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
  readonly #placement = new AbortController();
  #executing: CoreCommand<Reference> | undefined;
  readonly #session: PlatformSession<Reference>;

  constructor(options: PlatformOptions<Reference>) {
    const { id, apiVersion, host, group, load, authorize } = capturePlatformOptions(options);
    this.id = id;
    this.apiVersion = apiVersion;
    const ports = Object.freeze({
      host,
      group,
      authorize,
      loadModule: createModuleLoader(load, authorize),
    });
    this.#session = new PlatformSession(ports);
    this.#catalog = new ArtifactCatalog(id, apiVersion, this.#session.requireActive);
    this.catalog = this.#catalog.facade;
    this.#publisher = new SnapshotPublisher<PlatformSnapshot>(
      (previous) => this.#snapshot(previous),
      host.reportError,
    );
    this.#hostObservation = new HostObservation(host, () => {
      if (this.#session.state.phase === "disposed") return;
      this.#placementSignal();
      this.#publish();
    });
    this.diagnostics = diagnosticView(this.#publisher.view, this.#hostObservation);
    Object.freeze(this);
  }

  get status() {
    return this.#session.state.phase;
  }

  // Every operation is a standalone function, like the Host facade, so callers may pass it around.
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
        this.#publishBeforeCancellation(() => this.#supersede(retired));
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
    ).preview();
  };

  readonly activate: Platform<Reference>["activate"] = async (target, options = {}) => {
    this.#session.requireActive();
    const roots = this.#captureRoots(target);
    const declaration = capturePlainRecord(options, "Activation options", {
      fields: activationOptionFields,
    });
    const signal = declaration.signal;
    const removing = this.#resolveRemoval(declaration.remove);
    signal?.throwIfAborted();
    let admittedOperation: ActivationOperation<Reference> | undefined;
    try {
      const operation = await this.#admit(() => {
        admittedOperation = this.#beginActivation(roots(), removing, signal);
        return admittedOperation;
      }, signal);
      const { loadModule } = this.#session.ports;
      const loaded = new Map(
        await waitForAll(
          operation.plan.pendingSelections(),
          AbortSignal.any([operation.signal, this.#placement.signal]),
          async ({ artifact }, signal) => [artifact, await loadModule(artifact, signal)] as const,
        ),
      );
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
  };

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
    this.#publishBeforeCancellation(() => state.cancellation.abort(freezeAbortReason()));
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
      if (roots.length) this.#placementSignal().throwIfAborted();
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
    if (activation.selections.size) this.#placementSignal().throwIfAborted();
    operation.signal.throwIfAborted();
    activation.assertValid();
    const { host, group, authorize } = this.#session.ports;
    const pending = activation.pendingSelections();
    const removal = stageRemovals(host.change, activation.removals);
    if (!pending.length && !removal) {
      this.#commitSelections(activation);
      return undefined;
    }
    const change = removal ?? host.change();
    this.#stageSelections(change, pending, loaded, group);
    const corePlan = await host.plan(change, operation.signal);
    const signal = AbortSignal.any([operation.signal, corePlan.revisionSignal]);
    signal.throwIfAborted();
    await waitForAll(
      this.#admission(pending, corePlan.report.candidates),
      signal,
      (origin, admissionSignal) =>
        authorizeArtifact(authorize, origin, "activate", admissionSignal),
    );
    signal.throwIfAborted();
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
        plugin,
        configuration: selection.artifact.configuration,
        origin: selection.artifact.origin,
      };
      const installation = selection.registration.installation;
      if (installation) change.replace(installation, declaration);
      else
        selection.registration.bindInstallation(
          change.install(selection.registration.id, declaration, group),
        );
    }
  }

  #admission(
    pending: ReadonlyArray<Selection<Reference>>,
    candidates: PlanReport["candidates"],
  ): ArtifactOrigin[] {
    if (!candidates.installations.length) return [];
    const owned = new Map(pending.map(({ registration }) => [registration.id, registration.name]));
    if (candidates.action === "prepare") {
      for (const registration of this.#registrations.values())
        if (registration.installation) owned.set(registration.id, registration.name);
    }
    const origins: ArtifactOrigin[] = [];
    for (const candidate of candidates.installations) {
      const name = owned.get(candidate.id);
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

  async #release(completion: Promise<void>) {
    const ports = this.#session.ports;
    const selections = Array.from(this.#registrations.values(), (record) => record.selection);
    try {
      const change = stageRemovals(ports.host.change, selections);
      if (change) await ports.host.apply(await ports.host.plan(change));
    } catch (error) {
      this.#session.state = activeSession(ports);
      this.#publish();
      throw error;
    }
    this.#commitRemovals(selections);
    this.#catalog.clear();
    this.#session.state = { phase: "disposed", completion };
    try {
      batchSnapshotNotifications(() => {
        // Foreign withdrawal can synchronously read both the boundary and its snapshot.
        this.#publisher.invalidate();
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
      this.#publishBeforeCancellation(() => this.#supersede(plan.removals));
    }
  }

  #commitRemovals(selections: Iterable<Selection<Reference>>) {
    for (const { registration } of selections) {
      this.#registrations.delete(registration.name);
      this.#members = undefined;
      registration.remove();
    }
  }

  #supersede(selections: Iterable<Selection<Reference>>) {
    for (const selection of selections)
      for (const operation of this.#operations) operation.supersede(selection);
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

  #placementSignal(): AbortSignal {
    const { signal } = this.#placement;
    if (signal.aborted) return signal;
    const { host, group } = this.#session.ports;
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

// The waits of one activation are independent, so it takes as long as the slowest rather than their
// sum. The first failure ends the other waits and becomes the result; a load another activation
// shares keeps running for it. Each wait observes its own signal, because the runtime's EventTarget
// makes every listener registered on one shared signal cost O(listeners).
async function waitForAll<Item, Result>(
  items: ReadonlyArray<Item>,
  signal: AbortSignal,
  wait: (item: Item, signal: AbortSignal) => Promise<Result>,
): Promise<Result[]> {
  const controllers = items.map(() => new AbortController());
  let cancelled = false;
  const cancel = (reason: unknown) => {
    if (cancelled) return;
    cancelled = true;
    const cancellation = reason === undefined ? freezeAbortReason() : reason;
    for (const controller of controllers) controller.abort(cancellation);
  };
  const detach = onAbort(signal, cancel);
  try {
    return await Promise.all(
      items.map(async (item, index) => {
        try {
          return await wait(item, controllers[index]!.signal);
        } catch (error) {
          cancel(error);
          throw error;
        }
      }),
    );
  } finally {
    detach();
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
