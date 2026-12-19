import type { ScheduleDeadline } from "../primitives/deadline.js";
import { createCancellation, type CancellationSignal } from "../primitives/cancellation.js";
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
import type { Awaitable } from "../lifetime/resource.js";
import { Lifetime } from "../lifetime/lifetime.js";
import type { ReleaseFailure } from "../lifetime/release-failure.js";
import { EventHub } from "../events/event-hub.js";
import { ContributionRegistry } from "../contributions/contribution-registry.js";
import { SnapshotPublisher, batchSnapshotNotifications } from "../observation/snapshot-view.js";
import { observeCompletion } from "../primitives/async-result.js";
import { waitForResult } from "../primitives/wait-for-result.js";
import { SerialQueue } from "../primitives/serial-queue.js";
import { ChangeSets } from "../composition/change-set.js";
import {
  installationIds,
  type InstallationReader,
  type InstallationRecord,
  type ResolvedInstallationDeclaration,
} from "../composition/installation.js";
import {
  InstallationGraph,
  type InstallationLayers,
  type InstallationValues,
} from "../composition/installation-graph.js";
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
import type { CommittedState, HealthyState, NextCommittedState } from "./committed-state.js";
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
  readonly #installations: InstallationReader = {
    statusOf: (record) =>
      installationExecution(record, this.#requireHealthy(), this.#transition?.affected).status,
    originOf: (record) => this.#requireHealthy().declarations.get(record)!.origin,
  };
  readonly #retirements: Retirements;
  // Undefined requests a full projection. A graph change must release removed identities before the next read.
  #changedInstallations: Set<InstallationRecord> | undefined;
  readonly #publisher: SnapshotPublisher<HostSnapshot>;
  #state: CommittedState;
  #transition: ExecutionTransition | undefined;
  // Diagnostics of the last failed transition: a commit clears it, but never advances because of it.
  #lastTransitionFailure: ErrorSnapshot | undefined;
  // Includes unpublished and restoring generations until their actual Lifetime disposal succeeds.
  readonly #owned = new Set<Instance>();
  #pendingRecordings: ReleaseFailure[] | undefined;
  #observationPhase: "active" | "draining" | "closing" | "closed" = "active";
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
      joinedFailure: (failure: ReleaseFailure) => {
        if (this.#isQuarantined()) failure.record();
        else (this.#pendingRecordings ??= []).push(failure);
      },
      unjoinedFailure: (instance: Instance, failure: ReleaseFailure) =>
        this.#reportReleaseFailure(instance, failure),
      changed: (instance: Instance) => this.#instanceChanged(instance),
    });
    this.#retirements = new Retirements(this.#environment.unjoinedFailure);
    const graph = new InstallationGraph(new Map());
    this.#state = Object.freeze({
      revision: 0,
      groups: new Map(),
      graph,
      declarations: graph.table<ResolvedInstallationDeclaration>(),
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
    const revision = this.#plans.begin();
    // Invalid signals leave the draft intact. A valid cancellation belongs to the planning attempt.
    const linked = signal === undefined ? undefined : createCancellation(revision.signal, signal);
    const newInstallations: InstallationRecord[] = [];
    try {
      const operations = this.#drafts.take(change);
      for (const operation of operations) {
        if (operation.kind !== "install") continue;
        operation.installation.projectFrom(revision.pending);
        newInstallations.push(operation.installation);
      }
      const validity = linked?.signal ?? revision.signal;
      validity.throwIfAborted();
      const compiled = await compileChange({ current, operations, validity });
      validity.throwIfAborted();
      return this.#plans.issue(compiled, revision);
    } catch (error) {
      for (const record of newInstallations) record.remove();
      throw error;
    } finally {
      linked?.[Symbol.dispose]();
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
        transition.finishPreparation();
        return this.#commit(prepared, previous.instances);
      }

      if (previous.phase === "running") {
        const errors = await this.#retirements.release(affectedInstances);
        if (!this.#released(affectedInstances, errors))
          throw await this.#quarantine([], prepared, "stop", errors);
      }
      if (prepared.intent === "stop") return this.#commit(prepared);

      // Commit and release the transition in one turn. A yield would expose the revision before its snapshots.
      const instances =
        previous.phase === "running"
          ? previous.instances.copyFor(prepared.graph)
          : prepared.graph.table<Instance>();
      const scope = { graph: prepared.graph, declarations: prepared.declarations, instances };
      const failures = new PreparationFailures(this.reportError);
      try {
        await this.#prepare(scope, prepared.candidateLayers, failures, transition);
        transition.finishPreparation();
      } catch (error) {
        if (transition.interruption)
          throw await this.#quarantine([failures.seal(error)], prepared, "prepare");
        // Retirement has released every affected predecessor. Any affected Instance still owned is new.
        const candidates = [...this.#owned].filter((instance) =>
          prepared.affected.has(instance.installation),
        );
        const errors = await this.#retirements.release(candidates);
        // Cancellation can enter recovery before setup rejects independently. Join its receipt first.
        const failure = failures.seal(error);
        if (!this.#released(candidates, errors))
          throw await this.#quarantine([failure], prepared, "prepare", errors);

        const affected = installationIds(prepared.affected);
        if (previous.phase === "stopped") {
          // The committed graph is unchanged, so a failed start records diagnostics without a revision.
          this.#lastTransitionFailure = RecordedFailure.capture(failure);
          throw this.#transitionError("Startup failed", failure, "restored", affected, "prepare");
        }

        const restoration = { ...previous, instances: previous.instances.copyFor(previous.graph) };
        const restoreFailures = new PreparationFailures(this.reportError);
        try {
          transition.beginRestoration(this.#restorationDeadline);
          await this.#prepare(restoration, prepared.previousLayers, restoreFailures, transition);
          transition.finishPreparation();
          this.#advance(restoration, RecordedFailure.capture(failure));
          this.#publish(restoration.instances, prepared.previousLayers);
        } catch (restoreError) {
          const causes = [failure, restoreFailures.seal(restoreError)];
          try {
            transition.close();
          } catch (closeError) {
            causes.push(closeError);
          }
          throw await this.#quarantine(causes, prepared, "restore");
        }
        throw this.#transitionError(
          "Change failed; previous declarations were restored",
          failure,
          "restored",
          affected,
          "prepare",
        );
      }
      try {
        return this.#commit(prepared, instances);
      } catch (error) {
        throw await this.#quarantine([error], prepared, "publish");
      }
    } finally {
      transition.close();
      this.#transition = undefined;
      // A revision change retires every pending identity. Otherwise only this Plan's new
      // records have lost their authority, and competing Plans must remain usable.
      if (this.#state === previous && prepared.graph !== previous.graph)
        for (const record of prepared.affected) if (!previous.graph.has(record)) record.remove();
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

  // A retirement receipt can settle before the real work. Only a healthy Host may proceed.
  #released(instances: ReadonlyArray<Instance>, errors: ReadonlyArray<ReleaseFailure>) {
    return (
      !this.#isQuarantined() &&
      !errors.length &&
      instances.every((instance) => instance.lifetime.phase === "disposed")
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
        Lifetime.cancelPreparation(
          instances.map((instance) => instance.lifetime),
          reason,
        );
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
        subscription[Symbol.dispose]();
      }
    }
  }

  #commit(prepared: PreparedTransition, instances?: InstallationValues<Instance>) {
    const previous = this.#requireHealthy().graph;
    if (prepared.graph !== previous) {
      for (const record of prepared.affected) {
        if (!prepared.graph.has(record)) record.remove();
        else if (!previous.has(record)) record.projectFrom(this.#installations);
      }
    }
    this.#advance({
      groups: prepared.groups,
      graph: prepared.graph,
      declarations: prepared.declarations,
      ...(instances === undefined
        ? { phase: "stopped" as const }
        : { phase: "running" as const, instances }),
    });
    if (instances) this.#publish(instances, prepared.candidateLayers);
    return this.#result(prepared.affected);
  }

  #publish(instances: InstallationValues<Instance>, layers: InstallationLayers) {
    for (const layer of layers)
      for (const record of layer) instances.get(record)!.lifetime.publish();
  }

  #advance(next: NextCommittedState, failure?: ErrorSnapshot) {
    const previous = this.#requireHealthy();
    const revision = previous.revision + 1;
    this.#state = Object.freeze({ ...next, revision });
    this.#lastTransitionFailure = failure;
    // Only a different graph can invalidate the declaration positions used by diagnostics.
    if (next.graph !== previous.graph) this.#changedInstallations = undefined;
    // Identity projections must be current before invalidation can reenter the Host.
    if (next.phase === "quarantined") {
      for (const { id, origin, status } of next.graph.installations)
        next.graph.byId.get(id)!.projectFrom({ status, origin });
      this.#drafts.close(revision);
      this.#plans.invalidate(quarantinedHost(revision));
    } else {
      this.#plans.invalidate(stalePlan(revision - 1, revision));
    }
  }

  #quarantine(
    errors: ReadonlyArray<unknown>,
    prepared: PreparedTransition | undefined,
    phase: FailurePhase,
    releases: ReadonlyArray<ReleaseFailure> = [],
  ): Promise<DougongError> {
    const causes = [...errors, ...releases.map((failure) => failure.reason)];
    const interruption = this.#transition?.interruption;
    if (interruption) {
      if (releases.length) this.#recordQuarantine(releases);
      // Ending the wait contributes no new failure. Caller cancellation and independent failures do.
      const independent = causes.filter((error) => error !== ExecutionTransition.quarantineSettled);
      if (!independent.length) return interruption;
      return interruption.then((quarantine) =>
        this.#transitionError(
          "Operation failed while Host was quarantined",
          new AggregateError([...independent, quarantine], "Execution failed during quarantine"),
          "quarantined",
          prepared ? installationIds(prepared.affected) : [],
          phase,
        ),
      );
    }
    const previous = this.#requireHealthy();
    const failures = new FailureGroup(quarantineFailureMessage);
    const remaining = [...this.#owned];
    const affectedInstallations = prepared
      ? installationIds(prepared.affected)
      : [...new Set(remaining.map((instance) => instance.installation.id))];
    const work = Promise.resolve().then(async () => {
      const cleanupErrors = await this.#retirements.release(remaining);
      const cause = new AggregateError(
        [...causes, ...cleanupErrors.map((failure) => failure.reason)],
        quarantineFailureMessage,
      );
      // Cleanup completion refines diagnostics; it cannot grant another committed revision.
      if (cleanupErrors.length) this.#recordQuarantine(cleanupErrors);
      return this.#transitionError(
        "Host is quarantined after execution could not establish a healthy state",
        cause,
        "quarantined",
        affectedInstallations,
        phase,
      );
    });
    const finish = () => {
      this.#observationPhase = "draining";
      this.#sealObservationsWhenComplete();
    };
    void work.then(finish, finish);
    for (const instance of remaining) instance.lifetime.block();
    this.#advance({
      phase: "quarantined",
      failures,
      groups: previous.groups,
      graph: projectQuarantinedGraph(previous),
    });
    this.#recordQuarantine(releases, errors);
    return work;
  }

  #recordQuarantine(releases: readonly ReleaseFailure[], errors: readonly unknown[] = []) {
    if (this.#state.phase !== "quarantined")
      throw new Error("Host must be quarantined before recording failures");
    const { failures } = this.#state;
    batchSnapshotNotifications(() => {
      // Error accessors can read the Host. Publish the evidence and its unresolved obligations together.
      this.#publisher.invalidate();
      // Other releases can still be waiting when a deadline ends the command.
      const pending = this.#pendingRecordings;
      this.#pendingRecordings = undefined;
      if (pending) for (const failure of pending) failure.record();
      failures.append([...errors, ...releases.map((failure) => failure.record())]);
      this.#notify();
    });
  }

  #reportReleaseFailure(instance: Instance, failure: ReleaseFailure) {
    if (this.#state.phase !== "quarantined") {
      const receipt = this.#quarantine([], undefined, "release", [failure]);
      this.#transition?.interrupt(receipt);
      void receipt.then(this.reportError, this.reportError);
      return;
    }
    this.#recordQuarantine([failure]);
    this.reportError(
      this.#transitionError(
        "Instance release failed after Host quarantine",
        failure.reason,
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
    if (affected?.size && this.#changedInstallations) {
      const { byId } = this.#state.graph;
      if (affected.size >= byId.size) this.#changedInstallations = undefined;
      else {
        // A transition spans two graphs. Only committed identities have a snapshot position.
        for (const record of affected)
          if (byId.get(record.id) === record) this.#changedInstallations.add(record);
      }
    }
    batchSnapshotNotifications(() => {
      this.#publisher.invalidate();
      this.#plans.publish();
    });
    this.#sealObservationsWhenComplete();
  }

  #sealObservationsWhenComplete() {
    if (this.#observationPhase !== "draining" || this.#transition || this.#owned.size) return;
    this.#observationPhase = "closing";
    // The enclosing notification batch must deliver its final snapshot before subscriptions detach.
    void Promise.resolve().then(() => {
      this.#observationPhase = "closed";
      this.#contributions.sealHostViews();
      this.#publisher[Symbol.dispose]();
    });
  }
}
