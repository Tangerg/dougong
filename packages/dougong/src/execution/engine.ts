import type { ScheduleDeadline } from "../primitives/deadline.js";
import { type CancellationSource, createCancellation } from "../primitives/cancellation.js";
import type { CancellationSignal } from "../primitives/cancellation-signal.js";
import {
  DougongError,
  isCancellationReason,
  quarantinedHost,
  hostQuarantinedCode,
  transitionFailedCode,
} from "../errors/dougong-error.js";
import { FailureGroup, RecordedFailure, type ErrorSnapshot } from "../errors/recorded-failure.js";
import {
  contractId,
  readRequirement,
  type ExtensionPoint,
  type OptionalService,
  type Service,
} from "../contracts/contracts.js";
import { disposeSymbol, type Awaitable } from "../lifetime/resource.js";
import { EventHub } from "../events/event-hub.js";
import { ContributionRegistry } from "../contributions/contribution-registry.js";
import { SnapshotPublisher, batchSnapshotNotifications } from "../observation/snapshot-view.js";
import { observeCompletion } from "../primitives/async-result.js";
import { freezeAbortReason } from "../primitives/abort-reason.js";
import { waitForResult } from "../primitives/wait-for-result.js";
import { SerialQueue } from "../primitives/serial-queue.js";
import type { ReleaseFailure } from "../lifetime/lifetime.js";
import { ChangeSets } from "../composition/change-set.js";
import { installationIds, type InstallationRecord } from "../composition/installation.js";
import { InstallationGraph, type InstallationLayers } from "../composition/installation-graph.js";
import { compileChange } from "../composition/planner.js";
import {
  PlanAuthority,
  stalePlan,
  type Plan,
  type PreparedTransition,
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
import {
  installationExecution,
  projectHostSnapshot,
  projectQuarantinedGraph,
} from "./host-snapshot.js";
import { Instance, type InstanceEnvironment, type PreparationScope } from "./instance.js";
import { Retirements } from "./retirements.js";
import { PreparationFailures } from "./preparation-failures.js";
import { ExecutionTransition } from "./transition.js";

type FailurePhase = "stop" | "prepare" | "restore" | "publish" | "release";

const quarantineFailureMessage = "Execution could not establish a healthy state";
const hostBusyCode = "HOST_BUSY";
const serviceUnavailableCode = "SERVICE_UNAVAILABLE";

const transitionPhase = { start: "starting", stop: "stopping", change: "changing" } as const;

export class Engine {
  readonly name: string;
  readonly reportError: (error: unknown) => void;
  readonly #restorationDeadline: ScheduleDeadline | undefined;
  readonly #environment: InstanceEnvironment;
  readonly #contributions: ContributionRegistry;
  readonly #commands = new SerialQueue();
  readonly #plans = new PlanAuthority();
  readonly #drafts = new ChangeSets();
  readonly #retirements: Retirements;
  // Dropping the row changes on execution replacement releases retired Installations before the next read.
  #changedInstallations: Set<InstallationRecord> | undefined;
  readonly #publisher: SnapshotPublisher<HostSnapshot>;
  #state: CommittedState;
  #transition: ExecutionTransition | undefined;
  // Diagnostics of the last failed transition: a commit clears it, but never advances because of it.
  #lastTransitionFailure: ErrorSnapshot | undefined;
  // Includes unpublished and restoring generations until their actual Lifetime disposal succeeds.
  readonly #owned = new Set<Instance>();
  #quarantineWork: Promise<DougongError> | undefined;
  #observationPhase: "active" | "closing" | "closed" = "active";
  #generation = 0;

  constructor(options: HostOptions) {
    const captured = captureHostOptions(options);
    this.name = captured.name;
    this.reportError = captured.reportError;
    this.#restorationDeadline = captured.restorationDeadline;
    this.#contributions = new ContributionRegistry(this.reportError);
    this.#environment = Object.freeze({
      hostName: captured.name,
      log: captured.log,
      events: new EventHub(),
      contributions: this.#contributions,
      shutdownDeadline: captured.shutdownDeadline,
      report: this.reportError,
      releaseFailed: (instance: Instance, failure: ReleaseFailure) =>
        this.#releaseFailed(instance, failure),
      changed: (instance: Instance) => this.#instanceChanged(instance),
    });
    this.#retirements = new Retirements((instance, error) =>
      this.#reportReleaseFailure(instance, error),
    );
    this.#state = Object.freeze({
      revision: 0,
      groups: new Map(),
      graph: new InstallationGraph(new Map()),
      declarations: new Map(),
      phase: "stopped",
    });
    this.#publisher = new SnapshotPublisher(
      (previous) => this.#snapshot(previous),
      this.reportError,
    );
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
    return this.#state.groups.get(id);
  }

  change(): ChangeSet {
    this.#requireHealthy();
    return this.#drafts.create();
  }

  async plan(change: ChangeSet, signal?: CancellationSignal): Promise<Plan> {
    const current = this.#requireHealthy();
    const operations = this.#drafts.take(change);
    const newInstallations = operations.flatMap((operation) =>
      operation.kind === "install" ? [operation.installation] : [],
    );
    let linked: CancellationSource | undefined;
    try {
      const revision = this.#plans.begin(newInstallations);
      if (signal !== undefined) linked = createCancellation(revision.signal, signal);
      const validity = linked?.signal ?? revision.signal;
      validity.throwIfAborted();
      const compiled = await compileChange({ current, operations, validity });
      validity.throwIfAborted();
      return this.#plans.issue(compiled, revision);
    } catch (error) {
      this.#detachUncommitted(newInstallations);
      throw error;
    } finally {
      linked?.[disposeSymbol]();
    }
  }

  apply(plan: Plan, signal?: CancellationSignal): Promise<ApplyResult> {
    return this.#enqueue(async () => {
      const previous = this.#requireHealthy();
      const prepared = this.#plans.read(plan, previous.revision);
      if (prepared) return this.#execute(previous, prepared, signal, plan);
      this.#plans.consume(plan);
      return this.#result([]);
    }, signal);
  }

  start(signal?: CancellationSignal): Promise<ApplyResult> {
    return this.#lifecycle("start", signal);
  }
  stop(): Promise<ApplyResult> {
    return this.#lifecycle("stop");
  }

  async use<T, Result>(
    requirement: Service<T> | OptionalService<T>,
    callback: (value: T | undefined) => Awaitable<Result>,
  ): Promise<Awaited<Result>> {
    const provider = this.#service(requirement, callback);
    if (!provider) return await callback(undefined);
    return provider.instance.use<T, Result>(provider.id, callback);
  }

  useSync<T, Result>(
    requirement: Service<T> | OptionalService<T>,
    callback: (value: T | undefined) => Result,
  ): Result {
    const provider = this.#service(requirement, callback);
    if (provider) return provider.instance.useSync<T, Result>(provider.id, callback);
    const result = callback(undefined);
    if (observeCompletion(result, () => {}, this.reportError))
      throw new TypeError("Service callback must be synchronous");
    return result;
  }

  #service<T>(requirement: Service<T> | OptionalService<T>, callback: unknown) {
    if (typeof callback !== "function") throw new TypeError("Service callback must be a function");
    const { kind, id } = readRequirement(requirement);
    if (kind === "extensionPoint") throw new TypeError("Expected a Service");
    this.#requireHealthy();
    if (this.#state.phase !== "running")
      throw new DougongError(serviceUnavailableCode, "Host is not running");
    const provider = this.#state.graph.providers.get(id);
    if (!provider) {
      if (kind === "optional") return undefined;
      throw new DougongError(serviceUnavailableCode, "No provider for " + id);
    }
    if (this.#transition?.affected.has(provider))
      throw new DougongError(serviceUnavailableCode, "Service is changing: " + id);
    return { instance: this.#state.instances.get(provider)!, id };
  }

  contributions<T>(point: ExtensionPoint<T>) {
    const id = contractId(point, "extensionPoint");
    this.#requireHealthy();
    return this.#contributions.store<T>(id).hostView();
  }

  // A callback inside a transition cannot await a command queued behind that transition.
  #enqueue(command: () => Promise<ApplyResult>, signal?: CancellationSignal): Promise<ApplyResult> {
    if (this.#isQuarantined()) return Promise.reject(quarantinedHost(this.#state.revision));
    if (this.#transition) return Promise.reject(this.#busyTransition());
    return this.#commands.run(command, signal);
  }

  #lifecycle(intent: "start" | "stop", signal?: CancellationSignal) {
    return this.#enqueue(async () => {
      const current = this.#requireHealthy();
      const running = current.phase === "running";
      const reached = intent === "start" ? running : !running;
      if (reached) return this.#result([]);
      const prepared: PreparedTransition = {
        intent,
        graph: current.graph,
        declarations: current.declarations,
        groups: current.groups,
        affected: new Set(current.graph.order),
        previousLayers: running ? current.graph.layers : [],
        candidateLayers: running ? [] : current.graph.layers,
      };
      return this.#execute(current, prepared, signal);
    }, signal);
  }

  async #execute(
    previous: HealthyState,
    prepared: PreparedTransition,
    signal?: CancellationSignal,
    plan?: Plan,
  ): Promise<ApplyResult> {
    const affectedInstances = this.#idleAffectedInstances(previous, prepared.previousLayers);
    if (plan) this.#plans.consume(plan);
    const transition = new ExecutionTransition(
      transitionPhase[prepared.intent],
      prepared.affected,
      signal,
    );
    for (const instance of affectedInstances) instance.lifetime.block();
    this.#transition = transition;
    // Diagnostics observers may register new contributions synchronously at transition ingress.
    const publishContributions = this.#contributions.deferPublication();
    try {
      this.#notify(prepared.affected);
      if (prepared.intent === "start") transition.checkpoint();
      if (
        prepared.intent === "change" &&
        (previous.phase === "stopped" || !prepared.affected.size)
      ) {
        transition.checkpoint();
        transition.close();
        return this.#commitWithoutPreparation(
          prepared,
          previous.phase === "running" ? previous.instances : undefined,
        );
      }
      await this.#stopAffected(previous, affectedInstances, prepared);
      if (prepared.intent === "stop") return this.#commitWithoutPreparation(prepared);
      return await this.#startCandidate(prepared, previous, transition);
    } finally {
      transition.close();
      this.#transition = undefined;
      this.#detachUncommitted(prepared.affected);
      batchSnapshotNotifications(() => {
        publishContributions();
        this.#notify(prepared.affected);
      });
    }
  }

  // Busy rejects before the Plan is consumed, so the caller may retry the same Plan.
  #idleAffectedInstances(previous: HealthyState, layers: InstallationLayers) {
    if (previous.phase !== "running") return [];
    const instances = layers.flatMap((layer) =>
      layer.map((record) => previous.instances.get(record)!),
    );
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

  #commitWithoutPreparation(
    prepared: PreparedTransition,
    instances?: ReadonlyMap<InstallationRecord, Instance>,
  ) {
    this.#commit(prepared, instances);
    return this.#result(prepared.affected);
  }

  async #stopAffected(
    previous: HealthyState,
    affectedInstances: ReadonlyArray<Instance>,
    prepared: PreparedTransition,
  ) {
    if (previous.phase !== "running") return;
    const stopErrors = await this.#retirements.release(affectedInstances);
    if (
      this.#isQuarantined() ||
      stopErrors.length ||
      affectedInstances.some((instance) => instance.lifetime.phase !== "disposed")
    )
      throw await this.#quarantine(stopErrors, prepared, "stop");
  }

  async #startCandidate(
    prepared: PreparedTransition,
    previous: HealthyState,
    transition: ExecutionTransition,
  ): Promise<ApplyResult> {
    const instances = new Map(previous.instances);
    for (const record of prepared.affected) instances.delete(record);
    const scope = { graph: prepared.graph, declarations: prepared.declarations, instances };
    const failures = new PreparationFailures(this.reportError);
    try {
      await this.#prepare(scope, prepared.candidateLayers, failures, transition);
      transition.checkpoint();
      transition.close();
    } catch (error) {
      throw await this.#recoverPreparation(
        previous,
        prepared,
        instances,
        error,
        failures,
        transition,
      );
    }
    try {
      this.#commit(prepared, instances);
    } catch (error) {
      throw await this.#quarantine([error], prepared, "publish");
    }
    return this.#result(prepared.affected);
  }

  // Resolves to the rejection for the failed operation; it is "restored" only when the previous
  // declarations run again, and otherwise the Host is quarantined.
  async #recoverPreparation(
    previous: HealthyState,
    prepared: PreparedTransition,
    instances: Map<InstallationRecord, Instance>,
    cause: unknown,
    failures: PreparationFailures,
    transition: ExecutionTransition,
  ): Promise<DougongError> {
    if (this.#isQuarantined()) return this.#quarantine([failures.seal(cause)], prepared, "prepare");
    const candidates = [...instances.values()].filter((instance) =>
      prepared.affected.has(instance.installation),
    );
    const cleanupErrors = await this.#retirements.release(candidates);
    // Cancellation can enter recovery before setup rejects independently; join its receipt first.
    const failure = failures.seal(cause);
    if (
      this.#isQuarantined() ||
      cleanupErrors.length ||
      candidates.some((instance) => instance.lifetime.phase !== "disposed")
    )
      return this.#quarantine([failure, ...cleanupErrors], prepared, "prepare");
    const affected = installationIds(prepared.affected);
    if (previous.phase === "stopped") {
      // The committed graph is unchanged, so a failed start records diagnostics without a revision.
      this.#lastTransitionFailure = RecordedFailure.capture(failure);
      return this.#transitionError("Startup failed", failure, "restored", affected, "prepare");
    }
    for (const candidate of candidates) instances.delete(candidate.installation);
    await this.#restore(previous, instances, prepared, failure, transition);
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
    layers: InstallationLayers,
    failures: PreparationFailures,
    transition: ExecutionTransition,
  ) {
    const generation = ++this.#generation;
    for (const layer of layers) {
      this.#requireHealthy();
      transition.checkpoint();
      const instances = layer.map((record) => {
        const instance = new Instance(record, this.#environment, generation);
        this.#owned.add(instance);
        scope.instances.set(record, instance);
        return instance;
      });
      // One failure cancels its layer peers once. Prepared providers of earlier layers stay
      // available until their consumers finish cleanup.
      let cancelled = false;
      const cancelLayer = (reason: unknown) => {
        if (cancelled) return;
        cancelled = true;
        const cancellation = reason === undefined ? freezeAbortReason() : reason;
        for (const instance of instances) instance.lifetime.cancel(cancellation);
      };
      const subscription = transition.signal.onAbort(cancelLayer);
      try {
        const prepare = async (instance: Instance) => {
          const signal = instance.lifetime.signal;
          try {
            await instance.prepare(scope);
          } catch (error) {
            if (!isCancellationReason(signal, error)) failures.add(error);
            cancelLayer(error);
            throw error;
          }
        };
        // Recovery still joins the actual setup through its Lifetime.
        await waitForResult(transition.signal, () => Promise.all(instances.map(prepare)));
        this.#requireHealthy();
        for (const instance of instances) instance.lifetime.signal.throwIfAborted();
      } catch (error) {
        cancelLayer(error);
        throw error;
      } finally {
        subscription[disposeSymbol]();
      }
    }
  }

  async #restore(
    previous: RunningState,
    instances: Map<InstallationRecord, Instance>,
    failed: PreparedTransition,
    error: unknown,
    transition: ExecutionTransition,
  ) {
    this.#requireHealthy();
    const scope = { graph: previous.graph, declarations: previous.declarations, instances };
    const failures = new PreparationFailures(this.reportError);
    try {
      transition.beginRestoration(this.#restorationDeadline);
      await this.#prepare(scope, failed.previousLayers, failures, transition);
      transition.checkpoint();
      transition.close();
      const recorded = RecordedFailure.capture(error);
      this.#advance({ ...previous, instances });
      this.#lastTransitionFailure = recorded;
      this.#publish(instances, failed.previousLayers);
    } catch (restoreError) {
      const causes = [error, failures.seal(restoreError)];
      try {
        transition.close();
      } catch (closeError) {
        causes.push(closeError);
      }
      throw await this.#quarantine(causes, failed, "restore");
    }
  }

  #commit(prepared: PreparedTransition, instances?: ReadonlyMap<InstallationRecord, Instance>) {
    this.#advance({
      groups: prepared.groups,
      graph: prepared.graph,
      declarations: prepared.declarations,
      ...(instances === undefined
        ? { phase: "stopped" as const }
        : { phase: "running" as const, instances }),
    });
    this.#lastTransitionFailure = undefined;
    this.#requireHealthy();
    if (instances) this.#publish(instances, prepared.candidateLayers);
  }

  // Publication runs application code that can quarantine the Host, so each step rechecks health.
  #publish(instances: ReadonlyMap<InstallationRecord, Instance>, layers: InstallationLayers) {
    for (const layer of layers) {
      for (const record of layer) {
        instances.get(record)!.lifetime.publish();
        this.#requireHealthy();
      }
    }
  }

  #advance(next: NextCommittedState) {
    const previous = this.#requireHealthy();
    const revision = previous.revision + 1;
    this.#state = Object.freeze({ ...next, revision });
    if (
      next.phase === "quarantined" ||
      next.declarations !== previous.declarations ||
      next.instances !== previous.instances
    )
      this.#changedInstallations = undefined;
    // Identity projections must be current before invalidation can reenter the Host.
    if (next.phase === "quarantined") {
      for (const { id, origin, status } of next.graph.installations)
        next.graph.byId.get(id)!.projectFrom({ status, origin });
      this.#drafts.close(revision);
      this.#plans.invalidate(quarantinedHost(revision));
    } else {
      if (next.graph !== previous.graph) {
        for (const record of next.declarations.keys())
          if (!previous.declarations.has(record)) this.#attachInstallation(record);
        this.#detachUncommitted(previous.declarations.keys());
      }
      this.#plans.invalidate(stalePlan(revision - 1, revision));
    }
  }

  #releaseFailed(instance: Instance, failure: ReleaseFailure) {
    if (this.#isQuarantined()) return;
    const root = instance.lifetime;
    // A descendant deadline rejects its own receipt, not the actual shutdown work joined by the root.
    const descendantDeadline = failure.kind === "shutdown" && failure.owner !== root;
    if (!descendantDeadline && root.phase !== "active" && root.phase !== "sealed") return;
    if (!this.#owned.has(instance)) return;
    this.#reportReleaseFailure(instance, failure.error);
  }

  #quarantine(
    errors: ReadonlyArray<unknown>,
    prepared: PreparedTransition | undefined,
    phase: FailurePhase,
  ): Promise<DougongError> {
    const previous = this.#state;
    if (previous.phase === "quarantined") {
      const work = this.#quarantineWork ?? Promise.resolve(quarantinedHost(previous.revision));
      if (!errors.length) return work;
      // A concurrent operation owns its failure receipt, not another Host health transition.
      return work.then((quarantine) =>
        this.#transitionError(
          "Operation failed while Host was quarantined",
          new AggregateError([...errors, quarantine], "Execution failed during quarantine"),
          "quarantined",
          prepared ? installationIds(prepared.affected) : [],
          phase,
        ),
      );
    }
    const failures = new FailureGroup(quarantineFailureMessage);
    const remaining = [...this.#owned];
    const affectedInstallations = prepared
      ? installationIds(prepared.affected)
      : [...new Set(remaining.map((instance) => instance.installation.id))];
    const work = Promise.resolve().then(async () => {
      const cleanupErrors = await this.#retirements.release(remaining);
      const cause = new AggregateError([...errors, ...cleanupErrors], quarantineFailureMessage);
      // Cleanup completion refines diagnostics; it cannot grant another committed revision.
      if (cleanupErrors.length) {
        failures.append(cleanupErrors);
        this.#notify();
      }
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
      failures,
      groups: previous.groups,
      graph: projectQuarantinedGraph(previous),
    });
    this.#lastTransitionFailure = undefined;
    failures.append(errors);
    this.#notify();
    return work;
  }

  #reportReleaseFailure(instance: Instance, error: unknown) {
    if (this.#state.phase !== "quarantined") {
      void this.#quarantine([error], undefined, "release").then(this.reportError, this.reportError);
      return;
    }
    this.#state.failures.append([error]);
    this.#notify();
    this.reportError(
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

  #result(affected: Iterable<InstallationRecord>): ApplyResult {
    return Object.freeze({
      stateRevision: this.#state.revision,
      affectedInstallations: installationIds(affected),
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
    const engine = this;
    record.projectFrom({
      get status() {
        return installationExecution(record, engine.#requireHealthy(), engine.#transition?.affected)
          .status;
      },
      get origin() {
        return engine.#requireHealthy().declarations.get(record)!.origin;
      },
    });
  }

  #detachUncommitted(records: Iterable<InstallationRecord>) {
    for (const record of records) {
      if (this.#state.graph.byId.get(record.id) !== record)
        record.projectFrom({ status: "removed", origin: undefined });
    }
  }

  #snapshot(previous?: HostSnapshot): HostSnapshot {
    const snapshot = projectHostSnapshot(
      {
        name: this.name,
        status: this.status,
        state: this.#state,
        changing: this.#transition?.affected,
        unresolved: this.#isQuarantined() ? [...this.#owned] : [],
        failure: this.#lastTransitionFailure,
      },
      previous,
      this.#changedInstallations,
    );
    (this.#changedInstallations ??= new Set()).clear();
    return snapshot;
  }

  #instanceChanged(instance: Instance) {
    if (instance.lifetime.phase === "disposed") this.#owned.delete(instance);
    const state = this.#state;
    if (state.phase === "quarantined") this.#notify();
    else if (state.phase === "running" && state.instances.get(instance.installation) === instance) {
      this.#changedInstallations?.add(instance.installation);
      // Task and borrow activity cannot retire Plans or close Host observation.
      this.#publisher.invalidate();
    }
  }

  #notify(affected?: ReadonlySet<InstallationRecord>) {
    if (this.#observationPhase === "closed") return;
    if (affected?.size) this.#changedInstallations = undefined;
    batchSnapshotNotifications(() => {
      this.#publisher.invalidate();
      this.#plans.publish();
    });
    this.#sealObservationsWhenComplete();
  }

  #sealObservationsWhenComplete() {
    if (
      this.#observationPhase !== "active" ||
      !this.#isQuarantined() ||
      this.#transition ||
      this.#quarantineWork ||
      this.#owned.size
    )
      return;
    this.#observationPhase = "closing";
    // The enclosing notification batch must deliver its final snapshot before subscriptions detach.
    void Promise.resolve().then(() => {
      this.#observationPhase = "closed";
      this.#contributions.sealHostViews();
      this.#publisher[disposeSymbol]();
    });
  }
}
