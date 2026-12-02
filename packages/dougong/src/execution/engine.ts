import { ContractRegistry, type ContractRegistryWriter } from "../contracts/contract-registry.js";
import {
  DougongError,
  isCancellationReason,
  quarantinedHost,
  hostBusyCode,
  hostQuarantinedCode,
  serviceUnavailableCode,
  transitionFailedCode,
} from "../contracts/errors.js";
import { RecordedFailure } from "../contracts/recorded-failure.js";
import {
  captureContract,
  captureRequirement,
  requiredContract,
  type ExtensionPoint,
  type OptionalService,
  type Service,
} from "../contracts/contracts.js";
import { disposeSymbol, type Awaitable } from "../contracts/resource.js";
import { EventHub } from "../events/event-hub.js";
import { ContributionRegistry } from "../contributions/contribution-registry.js";
import { SnapshotPublisher, batchSnapshotNotifications } from "../observation/snapshot-view.js";
import { onAbort } from "../primitives/abort.js";
import { SerialQueue } from "../primitives/serial-queue.js";
import { combineFailures } from "../primitives/failures.js";
import { resolveValue, type ResolvedValue } from "../primitives/async-result.js";
import type { ReleaseFailure } from "../lifetime/lifetime.js";
import { ChangeSets } from "../composition/change-set.js";
import { HostIdentities } from "../composition/identities.js";
import type { InstallationRecord } from "../composition/installation.js";
import { InstallationGraph } from "../composition/installation-graph.js";
import { compileTransition } from "../composition/planner.js";
import {
  PlanAuthority,
  stalePlan,
  type Plan,
  type PreparedTransition,
  type ResolvedConfigurations,
} from "../composition/plan.js";
import type { ChangeSet, Group, Installation } from "../composition/declarations.js";
import type { HostSnapshot, HostStatus } from "../inspection/diagnostics.js";
import type { ApplyResult, HostOptions } from "./host-api.js";
import type {
  CommittedState,
  HealthyState,
  NextCommittedState,
  RunningState,
} from "./committed-state.js";
import { captureHostOptions } from "./host-options.js";
import { installationExecution, projectHostSnapshot } from "./host-snapshot.js";
import { Instance, type ExecutionScope, type InstanceEnvironment } from "./instance.js";
import { Retirements } from "./retirements.js";
import { PreparationFailures } from "./preparation-failures.js";
import { ExecutionTransition } from "./transition.js";

type FailurePhase = "stop" | "prepare" | "restore" | "publish" | "release";

const quarantineFailureMessage = "Execution could not establish a healthy state";

// A preparation attempt fills the generation it publishes; release still reads it as a scope.
type PreparationScope = ExecutionScope & {
  readonly instances: Map<InstallationRecord, Instance>;
};

export class Engine {
  readonly name: string;
  readonly #report: (error: unknown) => void;
  readonly #restorationTimeoutMilliseconds: number | undefined;
  readonly #environment: InstanceEnvironment;
  readonly #contracts = new ContractRegistry();
  readonly #contributions: ContributionRegistry;
  readonly #commands = new SerialQueue();
  readonly #plans = new PlanAuthority();
  readonly #drafts = new ChangeSets();
  readonly #identities = new HostIdentities();
  readonly #retirements: Retirements;
  readonly #publisher: SnapshotPublisher<HostSnapshot>;
  #state: CommittedState;
  #transition: ExecutionTransition | undefined;
  // Diagnostics of the last failed transition: a commit clears it, but never advances because of it.
  #failure: RecordedFailure | undefined;
  // Instances that quarantine could not release; late completion only removes entries.
  #unresolved: ReadonlyArray<Instance> = Object.freeze([]);
  #quarantineWork: Promise<DougongError> | undefined;
  #observationPhase: "active" | "closing" | "closed" = "active";
  #generation = 0;

  constructor(options: HostOptions) {
    const captured = captureHostOptions(options, this.#identities);
    this.name = captured.name;
    this.#report = captured.report;
    this.#restorationTimeoutMilliseconds = captured.restorationTimeoutMilliseconds;
    this.#contributions = new ContributionRegistry(this.#report);
    this.#environment = Object.freeze({
      resourceAuthority: captured.resourceAuthority,
      hostName: captured.name,
      log: captured.log,
      events: new EventHub(),
      contributions: this.#contributions,
      shutdownTimeoutMilliseconds: captured.shutdownTimeoutMilliseconds,
      report: this.#report,
      releaseFailed: (instance: Instance, failure: ReleaseFailure) =>
        this.#releaseFailed(instance, failure),
      changed: (instance: Instance) => this.#instanceChanged(instance),
    });
    this.#retirements = new Retirements((instance, error) =>
      this.#reportReleaseFailure(instance, error),
    );
    this.#state = Object.freeze({
      revision: 0,
      groups: captured.groups,
      graph: InstallationGraph.build(captured.declarations),
      configurations: new Map(),
      phase: "stopped",
    });
    this.#publisher = new SnapshotPublisher(() => this.#snapshot(), this.#report);
    this.#contracts.commit(this.#state.graph.contractKinds);
    for (const record of captured.declarations.keys()) this.#attachInstallation(record);
    Object.freeze(this);
  }

  get status(): HostStatus {
    return this.#isQuarantined() ? "quarantined" : (this.#transition?.phase ?? this.#state.phase);
  }
  get stateRevision() {
    return this.#state.revision;
  }
  get diagnostics() {
    return this.#publisher.view;
  }

  installation(id: string): Installation | undefined {
    return this.#state.graph.byId.get(id)?.facade;
  }

  group(id: string): Group | undefined {
    return this.#state.groups.get(id)?.facade;
  }

  explain(id: string) {
    const { graph } = this.#state;
    const installation = graph.byId.get(id);
    return graph.bindings(installation ? [installation] : []);
  }

  change(): ChangeSet {
    this.#requireHealthy();
    return this.#drafts.create(this.#identities);
  }

  async plan(change: ChangeSet, signal?: AbortSignal): Promise<Plan> {
    const current = this.#requireHealthy();
    const operations = this.#drafts.take(change);
    let validity = this.#plans.validationSignal;
    let detachCaller: (() => void) | undefined;
    let detachRevision: (() => void) | undefined;
    try {
      if (signal !== undefined) {
        const request = new AbortController();
        const cancel = (reason: unknown) => request.abort(reason);
        detachRevision = onAbort(validity, cancel);
        detachCaller = onAbort(signal, cancel);
        validity = request.signal;
        validity.throwIfAborted();
      }
      const prepared = await compileTransition({
        current,
        running: current.phase === "running",
        operations,
        intent: "change",
        contracts: this.#contracts,
        validity,
      });
      validity.throwIfAborted();
      // Validation is application code; a Contract kind claimed meanwhile still rejects the Plan.
      this.#contracts.assertKinds(prepared.graph.contractKinds);
      return this.#plans.issue(prepared, this.#state);
    } catch (error) {
      this.#detachUncommitted(
        operations.flatMap((operation) =>
          operation.kind === "install" ? [operation.installation] : [],
        ),
      );
      throw error;
    } finally {
      detachRevision?.();
      detachCaller?.();
    }
  }

  apply(plan: Plan, signal?: AbortSignal): Promise<ApplyResult> {
    return this.#enqueue(() => this.#execute(plan, signal), signal);
  }

  start(signal?: AbortSignal): Promise<ApplyResult> {
    return this.#lifecycle("start", signal);
  }
  stop(): Promise<ApplyResult> {
    return this.#lifecycle("stop");
  }

  use<T, Result>(
    requirement: Service<T> | OptionalService<T>,
    callback: (value: T | undefined) => Awaitable<Result>,
  ): Promise<ResolvedValue<Awaited<Result>>> {
    try {
      if (typeof callback !== "function")
        throw new TypeError("Service callback must be a function");
      const captured = captureRequirement(requirement);
      if (captured.kind === "extensionPoint") throw new TypeError("Expected a Service");
      const token = requiredContract(captured);
      this.#contracts.assertCompatible(token);
      this.#requireHealthy();
      if (this.#state.phase !== "running")
        throw new DougongError(serviceUnavailableCode, "Host is not running");
      const provider = this.#state.graph.providers.get(token.id);
      if (!provider) {
        if (captured.kind === "optional") return resolveValue(callback(undefined));
        throw new DougongError(serviceUnavailableCode, "No provider for " + token.id);
      }
      if (this.#transition?.affected.has(provider))
        throw new DougongError(serviceUnavailableCode, "Service is changing: " + token.id);
      const instance = this.#state.instances.get(provider);
      if (!instance)
        throw new DougongError(serviceUnavailableCode, "Service is not running: " + token.id);
      return instance.use<T, Result>(token.id, callback);
    } catch (error) {
      return Promise.reject(error);
    }
  }

  contributions<T>(point: ExtensionPoint<T>) {
    const token = captureContract(point, "extensionPoint");
    this.#contracts.remember(token);
    return this.#contributions.view<T>(token);
  }

  // A callback inside a transition cannot await a command queued behind that transition.
  #enqueue(command: () => Promise<ApplyResult>, signal?: AbortSignal): Promise<ApplyResult> {
    if (this.#isQuarantined()) return Promise.reject(quarantinedHost(this.#state.revision));
    if (this.#transition) return Promise.reject(this.#busyTransition());
    return this.#commands.run(command, signal).then(({ value }) => value);
  }

  #lifecycle(intent: "start" | "stop", signal?: AbortSignal) {
    return this.#enqueue(async () => {
      const current = this.#requireHealthy();
      const running = current.phase === "running";
      const reached = intent === "start" ? running : !running;
      if (reached) return this.#result([]);
      // Validation is user code too: reserve the same transition before entering it.
      if (intent === "start") {
        this.#transition = new ExecutionTransition(
          "starting",
          new Set(this.#state.graph.declarations.keys()),
          signal,
        );
        this.#notify();
      }
      try {
        const prepared = await compileTransition({
          current,
          running,
          operations: [],
          intent,
          contracts: this.#contracts,
          validity: this.#transition?.signal,
        });
        this.#transition?.checkpoint();
        return await this.#execute(this.#plans.issue(prepared, this.#state), signal);
      } finally {
        if (this.#transition) {
          this.#transition.close();
          this.#transition = undefined;
          this.#notify();
        }
      }
    }, signal);
  }

  async #execute(plan: Plan, signal?: AbortSignal): Promise<ApplyResult> {
    const previous = this.#requireHealthy();
    if (signal) AbortSignal.prototype.throwIfAborted.call(signal);
    const prepared = this.#plans.read(plan, previous.revision);
    if (prepared.report.intent === "change" && prepared.report.operations.length === 0) {
      this.#plans.consume(plan);
      return this.#result([]);
    }
    const reserved = this.#transition;
    const transition =
      reserved ??
      new ExecutionTransition(
        prepared.report.intent === "stop" ? "stopping" : "changing",
        prepared.affected,
        signal,
      );
    let affectedInstances: ReadonlyArray<Instance>;
    try {
      // Native cancellation registration can reject or reenter application code before admission.
      this.#requireHealthy();
      transition.checkpoint();
      affectedInstances = this.#idleAffectedInstances(previous, prepared);
    } catch (error) {
      transition.close();
      throw error;
    }
    this.#plans.consume(plan);
    let writer: ContractRegistryWriter;
    try {
      writer = this.#contracts.writer(prepared.graph.contractKinds);
    } catch (error) {
      transition.close();
      this.#detachUncommitted(prepared.graph.declarations.keys());
      throw error;
    }
    for (const instance of affectedInstances) instance.lifetime.block();
    // Startup validation and preparation share one visible transition; scopes are not snapshot state.
    this.#transition = transition;
    if (previous.phase === "running") transition.scopes.push(previous);
    // Diagnostics observers may register new contributions synchronously at transition ingress.
    this.#contributions.beginBatch();
    if (!reserved) this.#notify();
    try {
      if (previous.phase === "stopped" && prepared.report.intent !== "start") {
        transition.checkpoint();
        transition.close();
        return this.#commitStopped(prepared, writer);
      }
      await this.#stopAffected(previous, affectedInstances, prepared, writer);
      if (prepared.report.intent === "stop") return this.#commitStopped(prepared, writer);
      return await this.#startCandidate(prepared, previous, writer, transition);
    } finally {
      transition.close();
      this.#transition = undefined;
      this.#detachUncommitted(prepared.graph.declarations.keys());
      batchSnapshotNotifications(() => {
        this.#contributions.endBatch();
        this.#notify();
      });
    }
  }

  // Busy rejects before the Plan is consumed, so the caller may retry the same Plan.
  #idleAffectedInstances(previous: HealthyState, prepared: PreparedTransition) {
    if (previous.phase !== "running") return [];
    const instances = previous.graph.order
      .filter((record) => prepared.affected.has(record))
      .flatMap((record) => previous.instances.get(record) ?? []);
    const busy = instances.find((instance) => instance.lifetime.busy);
    if (busy) {
      throw new DougongError(hostBusyCode, "Affected work is still in flight", {
        details: {
          outcome: "rejected",
          installation: busy.installation.id,
          stateRevision: previous.revision,
        },
      });
    }
    return instances;
  }

  #commitStopped(prepared: PreparedTransition, writer: ContractRegistryWriter) {
    writer.commit();
    this.#commit(prepared);
    return this.#result(prepared.report.affectedInstallations);
  }

  async #stopAffected(
    previous: HealthyState,
    affectedInstances: ReadonlyArray<Instance>,
    prepared: PreparedTransition,
    writer: ContractRegistryWriter,
  ) {
    if (previous.phase !== "running") return;
    const stopErrors = await this.#retirements.release([previous], new Set(affectedInstances));
    if (
      this.#isQuarantined() ||
      stopErrors.length ||
      affectedInstances.some((instance) => instance.lifetime.phase !== "disposed")
    ) {
      writer.discard();
      throw await this.#quarantine(previous, stopErrors, prepared, "stop");
    }
  }

  async #startCandidate(
    prepared: PreparedTransition,
    previous: HealthyState,
    writer: ContractRegistryWriter,
    transition: ExecutionTransition,
  ): Promise<ApplyResult> {
    const retained = new Map(previous.phase === "running" ? previous.instances : []);
    for (const record of prepared.affected) retained.delete(record);
    const instances = new Map(retained);
    const scope = { graph: prepared.graph, instances };
    transition.scopes.push(scope);
    const failures = new PreparationFailures(this.#report);
    try {
      await this.#prepare(
        scope,
        prepared.affected,
        prepared.configurations,
        writer,
        failures,
        transition,
      );
      transition.checkpoint();
      // A concurrent durable claim can still reject this candidate without publishing anything.
      writer.commit();
      transition.close();
      failures.seal();
    } catch (error) {
      writer.discard();
      throw await this.#recoverPreparation(
        previous,
        retained,
        prepared,
        scope,
        error,
        failures,
        transition,
      );
    }
    try {
      this.#commit(prepared, instances);
    } catch (error) {
      throw await this.#quarantine(this.#state, [error], prepared, "publish");
    }
    return this.#result(prepared.report.affectedInstallations);
  }

  // Resolves to the rejection for the failed operation; it is "restored" only when the previous
  // declarations run again, and otherwise the Host is quarantined.
  async #recoverPreparation(
    previous: HealthyState,
    retained: Map<InstallationRecord, Instance>,
    prepared: PreparedTransition,
    scope: ExecutionScope,
    cause: unknown,
    failures: PreparationFailures,
    transition: ExecutionTransition,
  ): Promise<DougongError> {
    if (this.#isQuarantined())
      return this.#quarantine(previous, [failures.seal(cause)], prepared, "prepare");
    const candidates = new Set(
      [...scope.instances.values()].filter((instance) =>
        prepared.affected.has(instance.installation),
      ),
    );
    const cleanupErrors = await this.#retirements.release([scope], candidates);
    // Cancellation can enter recovery before setup rejects independently; join its receipt first.
    const failure = failures.seal(cause);
    if (
      this.#isQuarantined() ||
      cleanupErrors.length ||
      [...candidates].some((instance) => instance.lifetime.phase !== "disposed")
    )
      return this.#quarantine(previous, [failure, ...cleanupErrors], prepared, "prepare");
    const affected = prepared.report.affectedInstallations;
    if (previous.phase === "stopped") {
      // The committed graph is unchanged, so a failed start records diagnostics without a revision.
      this.#failure = new RecordedFailure(failure);
      return this.#transitionError("Startup failed", failure, "restored", affected, "prepare");
    }
    await this.#restore(previous, retained, prepared, failure, transition);
    return this.#transitionError(
      "Change failed; previous declarations were restored",
      failure,
      "restored",
      affected,
      "prepare",
    );
  }

  async #prepare(
    scope: PreparationScope,
    affected: ReadonlySet<InstallationRecord>,
    configurations: ResolvedConfigurations,
    writer: ContractRegistryWriter,
    failures: PreparationFailures,
    transition: ExecutionTransition,
  ) {
    const generation = ++this.#generation;
    for (const layer of scope.graph.layers) {
      this.#requireHealthy();
      transition.checkpoint();
      // Prepared providers must stay available until their consumers finish cleanup.
      const layerCancellation = new AbortController();
      const detachCancellation = onAbort(transition.signal, (reason) =>
        layerCancellation.abort(reason),
      );
      try {
        const instances = layer
          .filter((record) => affected.has(record))
          .map((record) => {
            const instance = new Instance(
              record,
              scope.graph.declarationFor(record),
              this.#environment,
              { generation, contracts: writer, signal: layerCancellation.signal },
            );
            scope.instances.set(record, instance);
            return instance;
          });
        const preparation = Promise.all(
          instances.map(async (instance) => {
            const signal = instance.lifetime.signal;
            try {
              await instance.prepare(scope, configurations.get(instance.installation)?.value);
            } catch (error) {
              if (!isCancellationReason(signal, error)) failures.add(error);
              layerCancellation.abort(error);
              throw error;
            }
          }),
        );
        await transition.waitFor(preparation);
        this.#requireHealthy();
        for (const instance of instances)
          AbortSignal.prototype.throwIfAborted.call(instance.lifetime.signal);
      } catch (error) {
        layerCancellation.abort(error);
        throw error;
      } finally {
        detachCancellation();
      }
    }
  }

  async #restore(
    previous: RunningState,
    retained: Map<InstallationRecord, Instance>,
    failed: PreparedTransition,
    error: unknown,
    transition: ExecutionTransition,
  ) {
    this.#requireHealthy();
    const instances = new Map(retained);
    const scope = { graph: previous.graph, instances };
    transition.scopes.push(scope);
    const failures = new PreparationFailures(this.#report);
    const writer = this.#contracts.writer(previous.graph.contractKinds);
    try {
      transition.beginRestoration(this.#restorationTimeoutMilliseconds);
      await this.#prepare(
        scope,
        failed.affected,
        previous.configurations,
        writer,
        failures,
        transition,
      );
      transition.checkpoint();
      failures.seal();
      writer.commit();
      transition.close();
      const recorded = new RecordedFailure(error);
      this.#advance({ ...previous, instances });
      this.#failure = recorded;
      this.#publishAffected(instances, failed.affected);
    } catch (restoreError) {
      transition.close();
      writer.discard();
      const cleanupErrors = this.#isQuarantined()
        ? []
        : await this.#retirements.release(
            [scope],
            new Set(
              [...instances.values()].filter((instance) =>
                failed.affected.has(instance.installation),
              ),
            ),
          );
      throw await this.#quarantine(
        previous,
        [error, failures.seal(restoreError), ...cleanupErrors],
        failed,
        "restore",
      );
    }
  }

  #commit(prepared: PreparedTransition, instances?: ReadonlyMap<InstallationRecord, Instance>) {
    this.#advance({
      groups: prepared.groups,
      graph: prepared.graph,
      configurations: prepared.configurations,
      ...(instances === undefined
        ? { phase: "stopped" as const }
        : { phase: "running" as const, instances }),
    });
    this.#failure = undefined;
    this.#requireHealthy();
    if (instances) this.#publishAffected(instances, prepared.affected);
  }

  // Publication runs application code that can quarantine the Host, so each step rechecks health.
  #publishAffected(
    instances: ReadonlyMap<InstallationRecord, Instance>,
    affected: ReadonlySet<InstallationRecord>,
  ) {
    for (const [record, instance] of instances) {
      if (affected.has(record)) instance.lifetime.publish();
      this.#requireHealthy();
    }
  }

  #advance(next: NextCommittedState) {
    const previous = this.#requireHealthy();
    const revision = previous.revision + 1;
    this.#state = Object.freeze({ ...next, revision });
    this.#projectInstallations(previous.graph);
    if (next.phase === "quarantined") {
      this.#plans.invalidate(quarantinedHost(revision));
      this.#drafts.close(revision);
    } else {
      this.#plans.invalidate(stalePlan(revision - 1, revision));
    }
  }

  // Handles follow the committed graph in the same step that advances it, before any invalidation
  // can observe them; a quarantined graph leaves terminal projections that no longer reach the Engine.
  #projectInstallations(previous: InstallationGraph) {
    const { graph } = this.#state;
    if (this.#isQuarantined()) {
      for (const [record, declaration] of graph.declarations)
        record.detach({ status: "quarantined", origin: declaration.origin });
      return;
    }
    for (const record of graph.declarations.keys())
      if (!previous.declarations.has(record)) this.#attachInstallation(record);
    for (const record of previous.declarations.keys())
      if (!graph.declarations.has(record)) record.detach({ status: "removed", origin: undefined });
  }

  #releaseFailed(instance: Instance, failure: ReleaseFailure) {
    if (this.#isQuarantined()) return;
    const root = instance.lifetime;
    // A descendant deadline rejects its own receipt, not the actual shutdown work joined by the root.
    const descendantDeadline = failure.kind === "shutdown" && failure.owner !== root;
    if (!descendantDeadline && root.phase !== "active" && root.phase !== "sealed") return;
    const record = instance.installation;
    if (
      (this.#state.phase !== "running" || this.#state.instances.get(record) !== instance) &&
      !this.#transition?.scopes.some((scope) => scope.instances.get(record) === instance)
    )
      return;
    this.#reportReleaseFailure(instance, failure.error);
  }

  #quarantine(
    previous: CommittedState,
    errors: ReadonlyArray<unknown>,
    prepared: PreparedTransition | undefined,
    phase: FailurePhase,
  ): Promise<DougongError> {
    if (this.#quarantineWork || this.#isQuarantined()) {
      const work = this.#quarantineWork ?? Promise.resolve(quarantinedHost(this.#state.revision));
      if (!errors.length) return work;
      // A concurrent operation owns its failure receipt, not another Host health transition.
      return work.then((quarantine) =>
        this.#transitionError(
          "Operation failed while Host was quarantined",
          new AggregateError([...errors, quarantine], "Execution failed during quarantine"),
          "quarantined",
          prepared?.report.affectedInstallations ?? [],
          phase,
        ),
      );
    }
    const execution = [
      ...(previous.phase === "running" ? [previous] : []),
      ...(this.#transition?.scopes ?? []),
    ];
    const owned = new Set(execution.flatMap((scope) => [...scope.instances.values()]));
    const remaining = [...owned].filter((instance) => instance.lifetime.phase !== "disposed");
    const affectedInstallations = prepared?.report.affectedInstallations ?? [
      ...new Set(remaining.map((instance) => instance.installation.id)),
    ];
    const work = Promise.resolve().then(async () => {
      const cleanupErrors = await this.#retirements.release(execution, new Set(remaining));
      const cause = new AggregateError([...errors, ...cleanupErrors], quarantineFailureMessage);
      // Cleanup completion refines diagnostics; it cannot grant another committed revision.
      this.#unresolved = Object.freeze(
        remaining.filter((instance) => instance.lifetime.phase !== "disposed"),
      );
      if (cleanupErrors.length) this.#appendFailures(cleanupErrors);
      this.#notify();
      return this.#transitionError(
        "Host is quarantined after execution could not establish a healthy state",
        cause,
        "quarantined",
        affectedInstallations,
        phase,
      );
    });
    // Reserve the single join before invalidation or notification can reenter the Engine.
    this.#quarantineWork = work;
    const forget = () => {
      this.#quarantineWork = undefined;
      this.#sealObservationsWhenComplete();
    };
    void work.then(forget, forget);
    for (const instance of remaining) instance.lifetime.block();
    this.#advance({
      phase: "quarantined",
      groups: previous.groups,
      graph: previous.graph,
      configurations: previous.configurations,
    });
    this.#unresolved = Object.freeze(remaining);
    this.#failure = undefined;
    this.#notify();
    // Reading an external Error can execute accessors; availability is already terminal.
    this.#failure = new RecordedFailure(new AggregateError(errors, quarantineFailureMessage));
    this.#notify();
    return work;
  }

  #appendFailures(errors: ReadonlyArray<unknown>) {
    this.#failure = new RecordedFailure(
      new AggregateError([this.#failure, ...errors], quarantineFailureMessage),
    );
  }

  #reportReleaseFailure(instance: Instance, error: unknown) {
    if (!this.#isQuarantined()) {
      void this.#quarantine(this.#state, [error], undefined, "release").then(
        this.#report,
        this.#report,
      );
      return;
    }
    this.#appendFailures([error]);
    this.#notify();
    this.#report(
      this.#transitionError(
        "Instance release failed after Host quarantine",
        error,
        "quarantined",
        [instance.installation.id],
        "release",
      ),
    );
  }

  #transitionError(
    message: string,
    cause: unknown,
    outcome: "restored" | "quarantined",
    affectedInstallations: ReadonlyArray<string>,
    phase: FailurePhase,
  ) {
    const code = outcome === "restored" ? transitionFailedCode : hostQuarantinedCode;
    return new DougongError(code, message, {
      cause,
      details: {
        outcome,
        phase,
        stateRevision: this.#state.revision,
        affectedInstallations,
      },
    });
  }

  #result(affectedInstallations: ReadonlyArray<string>): ApplyResult {
    return Object.freeze({
      stateRevision: this.#state.revision,
      affectedInstallations: Object.freeze([...affectedInstallations]),
    });
  }

  #isQuarantined(): boolean {
    return this.#state.phase === "quarantined";
  }

  #requireHealthy(): HealthyState {
    const state = this.#state;
    if (state.phase === "quarantined") throw quarantinedHost(state.revision);
    return state;
  }

  #busyTransition() {
    return new DougongError(hostBusyCode, "Another Host transition is in progress", {
      details: { outcome: "rejected", stateRevision: this.#state.revision },
    });
  }

  // Only committed records are attached, and they are detached in the step that removes them.
  #attachInstallation(record: InstallationRecord) {
    record.attach(() => ({
      status: installationExecution(record, this.#state, this.#transition?.affected).status,
      origin: this.#state.graph.declarationFor(record).origin,
    }));
  }

  #detachUncommitted(records: Iterable<InstallationRecord>) {
    for (const record of records) {
      if (!this.#state.graph.declarations.has(record))
        record.detach({ status: "removed", origin: undefined });
    }
  }

  #snapshot(): HostSnapshot {
    return projectHostSnapshot({
      name: this.name,
      status: this.status,
      state: this.#state,
      changing: this.#transition?.affected,
      unresolved: this.#unresolved,
      failure: this.#failure,
    });
  }

  #instanceChanged(instance: Instance) {
    if (this.#unresolved.includes(instance)) {
      if (instance.lifetime.phase === "disposed")
        this.#unresolved = Object.freeze(this.#unresolved.filter((entry) => entry !== instance));
      this.#notify();
      return;
    }
    const state = this.#state;
    if (state.phase === "running" && state.instances.get(instance.installation) === instance)
      this.#notify();
  }

  #notify() {
    if (this.#observationPhase === "closed") return;
    try {
      batchSnapshotNotifications(() => this.#publisher.invalidate(), this.#report);
    } catch (error) {
      this.#report(error);
    }
    this.#sealObservationsWhenComplete();
  }

  #sealObservationsWhenComplete() {
    if (
      this.#observationPhase !== "active" ||
      !this.#isQuarantined() ||
      this.#transition ||
      this.#quarantineWork ||
      this.#unresolved.length
    )
      return;
    this.#observationPhase = "closing";
    // The enclosing notification batch must deliver its final snapshot before subscriptions detach.
    queueMicrotask(() => {
      this.#observationPhase = "closed";
      const errors: unknown[] = [];
      try {
        this.#contributions.sealHostViews();
      } catch (error) {
        errors.push(error);
      }
      try {
        this.#publisher[disposeSymbol]();
      } catch (error) {
        errors.push(error);
      }
      if (errors.length) this.#report(combineFailures(errors, "Host observation sealing failed"));
    });
  }
}
