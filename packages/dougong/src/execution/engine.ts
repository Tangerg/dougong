import { freezeAbortReason } from '../primitives/abort-reason.js';
import { armDeadline, type ScheduleDeadline } from '../primitives/deadline.js';
import { combineFailures } from '../primitives/failures.js';
import { Cancellation, type CancellationSignal } from '../primitives/cancellation.js';
import {
  DougongError,
  isCancellationReason,
  quarantinedHost,
  hostQuarantinedCode,
  transitionFailedCode,
} from '../errors/dougong-error.js';
import { FailureGroup, RecordedFailure, type ErrorSnapshot } from '../errors/recorded-failure.js';
import {
  contractId,
  readRequirement,
  type ExtensionPoint,
  type OptionalService,
  type Service,
} from '../contracts/contracts.js';
import type { Awaitable } from '../lifetime/resource.js';
import { Lifetime } from '../lifetime/lifetime.js';
import { EventHub } from '../events/event-hub.js';
import { ContributionRegistry } from '../contributions/contribution-registry.js';
import { SnapshotPublisher, batchSnapshotNotifications } from '../observation/snapshot-view.js';
import { observeCompletion } from '../primitives/async-result.js';
import { waitForResult } from '../primitives/wait-for-result.js';
import { SerialQueue } from '../primitives/serial-queue.js';
import { stableList } from '../primitives/stable-list.js';
import { ChangeSets } from '../composition/change-set.js';
import {
  installationIds,
  type InstallationReader,
  type InstallationRecord,
  type ResolvedInstallationDeclaration,
} from '../composition/installation.js';
import { InstallationGraph, type InstallationValues } from '../composition/installation-graph.js';
import { compileChange } from '../composition/planner.js';
import {
  PlanAuthority,
  stalePlan,
  type Plan,
  type PreparedTransition,
} from '../composition/plan.js';
import type { ChangeSet, Group, Installation } from '../composition/declarations.js';
import type { HostSnapshot, HostStatus, InstanceSnapshot } from '../inspection/diagnostics.js';
import type { ApplyResult, HostOptions } from './host-api.js';
import type { CommittedState, HealthyState, NextCommittedState } from './committed-state.js';
import { captureHostOptions } from './host-options.js';
import {
  installationStatus,
  projectHostSnapshot,
  projectQuarantinedGraph,
} from './host-snapshot.js';
import { Instance, type InstanceEnvironment, type PreparationScope } from './instance.js';
import { Releases } from './releases.js';

// The command that is running. Quarantine names the step it interrupted.
interface Transition {
  readonly phase: (typeof transitionPhase)[PreparedTransition['intent']];
  readonly affected: ReadonlySet<InstallationRecord>;
  step: 'stop' | 'prepare' | 'restore';
  // Ends the wait for the setups that are running. Their Lifetimes still join them.
  attempt: Cancellation | undefined;
}

type FailurePhase = Transition['step'] | 'release';

const quarantineFailureMessage = 'Execution could not establish a healthy state';
const hostBusyCode = 'HOST_BUSY';
const serviceUnavailableCode = 'SERVICE_UNAVAILABLE';

const transitionPhase = { start: 'starting', stop: 'stopping', change: 'changing' } as const;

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
      installationStatus(record, this.#requireHealthy().phase, this.#transition?.affected),
    originOf: (record) => this.#requireHealthy().declarations.get(record)!.origin,
  };
  readonly #releases = new Releases();
  // Commits and running work change at different rates, so each has its own view.
  readonly #diagnostics: SnapshotPublisher<HostSnapshot>;
  readonly #instances: SnapshotPublisher<ReadonlyArray<InstanceSnapshot>>;
  #state: CommittedState;
  #transition: Transition | undefined;
  // Every failure since the running command or an independent quarantine began. Whoever reports
  // them closes the list, so each failure has one receiver and a later one goes to the reporter.
  #failures: unknown[] | undefined;
  // Diagnostics of the last failed transition: a commit clears it, but never advances because of it.
  #lastTransitionFailure: ErrorSnapshot | undefined;
  // Includes unpublished and restoring generations until their actual Lifetime disposal succeeds.
  readonly #owned = new Set<Instance>();
  #observing = true;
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
      releaseFailed: ({ installation }: Instance, reason: unknown) =>
        this.#releaseFailed(installation, reason),
      changed: (instance: Instance) => this.#instanceChanged(instance),
    });
    const graph = new InstallationGraph();
    this.#state = Object.freeze({
      revision: 0,
      groups: new Map(),
      graph,
      declarations: graph.table<ResolvedInstallationDeclaration>(),
      phase: 'stopped',
    });
    this.#diagnostics = new SnapshotPublisher<HostSnapshot>(
      (previous) =>
        projectHostSnapshot(
          {
            name: this.name,
            status: this.status,
            state: this.#state,
            changing: this.#transition?.affected,
            failure: this.#lastTransitionFailure,
          },
          previous,
        ),
      this.reportError,
    );
    this.#instances = new SnapshotPublisher<ReadonlyArray<InstanceSnapshot>>(
      (previous) =>
        stableList(
          previous,
          Array.from(this.#owned, (instance) => instance.snapshot),
        ),
      this.reportError,
    );
    Object.freeze(this);
  }

  get status(): HostStatus {
    return this.#isQuarantined() ? 'quarantined' : (this.#transition?.phase ?? this.#state.phase);
  }
  get stateRevision() {
    return this.#state.revision;
  }
  get diagnostics() {
    return this.#diagnostics.view;
  }
  get instances() {
    return this.#instances.view;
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
    const linked = signal === undefined ? undefined : new Cancellation([revision.signal, signal]);
    const newInstallations: InstallationRecord[] = [];
    try {
      const operations = this.#drafts.take(change);
      for (const operation of operations) {
        if (operation.kind !== 'install') continue;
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
    return this.#lifecycle('start', signal);
  }
  stop(): Promise<ApplyResult> {
    return this.#lifecycle('stop');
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
      throw new TypeError('Service callback must be synchronous');
    return result;
  }

  #service<T>(requirement: Service<T> | OptionalService<T>, callback: unknown) {
    if (typeof callback !== 'function') throw new TypeError('Service callback must be a function');
    const { kind, id } = readRequirement(requirement);
    if (kind === 'extensionPoint') throw new TypeError('Expected a Service');
    this.#requireHealthy();
    if (this.#state.phase !== 'running')
      throw new DougongError(serviceUnavailableCode, 'Host is not running');
    const provider = this.#state.graph.providerOf(id);
    if (!provider) {
      if (kind === 'optional') return undefined;
      throw new DougongError(serviceUnavailableCode, 'No provider for ' + id);
    }
    if (this.#transition?.affected.has(provider))
      throw new DougongError(serviceUnavailableCode, 'Service is changing: ' + id);
    return { instance: this.#state.instances.get(provider)!, id };
  }

  contributions<T>(point: ExtensionPoint<T>) {
    const id = contractId(point, 'extensionPoint');
    this.#requireHealthy();
    return this.#contributions.view<T>(id);
  }

  // A callback inside a transition cannot await a command queued behind that transition.
  #enqueue(command: () => Promise<ApplyResult>, signal?: CancellationSignal): Promise<ApplyResult> {
    if (this.#isQuarantined()) return Promise.reject(quarantinedHost(this.#state.revision));
    if (this.#transition) return Promise.reject(this.#busyTransition());
    return this.#commands.run(command, signal);
  }

  #lifecycle(intent: 'start' | 'stop', signal?: CancellationSignal) {
    return this.#enqueue(async () => {
      const current = this.#requireHealthy();
      const running = current.phase === 'running';
      const reached = intent === 'start' ? running : !running;
      if (reached) return this.#result([]);
      const { graph, declarations, groups } = current;
      const prepared: PreparedTransition = {
        intent,
        graph,
        declarations,
        groups,
        affected: new Set(graph.order),
        predecessors: running ? graph.order : [],
        candidates: running ? [] : graph.order,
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
    const { intent, affected, graph, declarations } = prepared;
    const retiring = this.#idleInstances(previous, prepared.predecessors);
    if (plan) this.#plans.consume(plan);
    const phase = transitionPhase[intent];
    const transition: Transition = { phase, affected, step: 'stop', attempt: undefined };
    this.#transition = transition;
    this.#failures = [];
    // Diagnostics observers may register new contributions synchronously at transition ingress.
    const publishContributions = this.#contributions.deferPublication();
    try {
      batchSnapshotNotifications(() => {
        for (const { lifetime } of retiring) lifetime.block();
        this.#notify();
      });
      if (retiring.length) await this.#release(retiring);
      // Nothing has stopped yet, so a withdrawn command leaves no trace.
      else signal?.throwIfAborted();
      const running = previous.phase === 'running';
      if (intent === 'stop' || (intent === 'change' && !running)) return this.#commit(prepared);

      // Commit and end the command in one turn. A yield would expose the revision before its
      // snapshots, or let the caller withdraw a change that still publishes.
      const instances = running ? previous.instances.copyFor(graph) : graph.table<Instance>();
      transition.step = 'prepare';
      try {
        await this.#prepare({ graph, declarations, instances }, prepared.candidates, signal);
        signal?.throwIfAborted();
      } catch (error) {
        const { cause, restoration } = await this.#rollBack(previous, prepared, error);
        const failure = RecordedFailure.capture(cause);
        if (restoration) {
          this.#advance(restoration, failure);
          this.#publish(restoration.instances, prepared.predecessors);
        }
        // The committed graph is unchanged, so a failed start records diagnostics without a revision.
        else this.#lastTransitionFailure = failure;
        throw this.#transitionError(
          restoration ? 'Change failed; previous declarations were restored' : 'Startup failed',
          cause,
          'restored',
          'prepare',
          installationIds(affected),
        );
      }
      return this.#commit(prepared, instances);
    } catch (error) {
      // Quarantine recorded every failure behind it. Its report replaces the interruption.
      if (!this.#isQuarantined()) throw error;
      await this.#releases.settled();
      throw this.#quarantineReport(transition.step, installationIds(affected));
    } finally {
      this.#transition = undefined;
      this.#failures = undefined;
      // A revision change retires every pending identity. Otherwise only this Plan's new
      // records have lost their authority, and competing Plans must remain usable.
      if (this.#state === previous && graph !== previous.graph)
        for (const record of affected) if (!previous.graph.has(record)) record.remove();
      batchSnapshotNotifications(() => {
        publishContributions();
        this.#notify();
      });
    }
  }

  // Only a completely released candidate lets the previous declarations run again.
  async #rollBack(
    previous: HealthyState,
    { affected, predecessors }: PreparedTransition,
    reason: unknown,
  ) {
    // Every affected predecessor has already stopped, so an affected Instance still owned is new.
    await this.#release([...this.#owned].filter(({ installation }) => affected.has(installation)));
    const failures = this.#failures!;
    // A setup can fail on its own after a cancellation. Only without such a failure is it the cause.
    if (!failures.length) failures.push(reason);
    const cause = combineFailures([...failures], 'Plugin preparation failed');
    if (previous.phase === 'stopped') return { cause };

    this.#transition!.step = 'restore';
    const restoration = { ...previous, instances: previous.instances.copyFor(previous.graph) };
    const budget = new Cancellation();
    try {
      const schedule = this.#restorationDeadline;
      const disarm =
        schedule
        && armDeadline(schedule, () => {
          const timeout = Object.assign(new Error('Restoration preparation timed out'), {
            name: 'TimeoutError',
          });
          failures.push(freezeAbortReason(timeout));
          budget.abort(timeout);
        });
      try {
        // The request that cancelled the candidate must not cancel its replacement.
        await this.#prepare(restoration, predecessors, budget.signal);
        budget.signal.throwIfAborted();
      } finally {
        disarm?.();
      }
    } catch (error) {
      if (!this.#isQuarantined()) {
        if (!failures.includes(error)) failures.push(error);
        this.#quarantine();
      }
      throw error;
    }
    return { cause, restoration };
  }

  // Busy rejects before the Plan is consumed, so the caller may retry the same Plan.
  #idleInstances(previous: HealthyState, records: ReadonlyArray<InstallationRecord>) {
    if (previous.phase !== 'running') return [];
    const instances = records.map((record) => previous.instances.get(record)!);
    const busy = instances.find((instance) => instance.lifetime.busy);
    if (busy) {
      throw new DougongError(hostBusyCode, 'Affected work is still in flight', {
        details: {
          outcome: 'rejected',
          installation: busy.installation.id,
          stateRevision: previous.revision,
        },
      });
    }
    return instances;
  }

  // Without a failure every requested Instance has stopped, because its consumers were asked too.
  async #release(instances: ReadonlyArray<Instance>) {
    await this.#releases.release(instances);
    this.#requireHealthy();
  }

  // A setup starts as soon as its own providers are ready. The first failure or cancellation
  // starts no more setups and cancels those still running. Prepared providers stay available
  // until their consumers finish cleanup.
  async #prepare(
    scope: PreparationScope,
    records: ReadonlyArray<InstallationRecord>,
    signal?: CancellationSignal,
  ) {
    const transition = this.#transition!;
    const generation = ++this.#generation;
    const ready = new Map<InstallationRecord, Promise<void>>();
    const preparing = new Set<Lifetime>();
    const attempt = new Cancellation(signal && [signal]);
    transition.attempt = attempt;
    attempt.signal.onAbort((reason) => Lifetime.cancelPreparation(preparing, reason));
    const prepare = async (record: InstallationRecord) => {
      for (const provider of scope.graph.providersOf(record)) {
        const preparation = ready.get(provider);
        if (preparation) await preparation;
      }
      this.#requireHealthy();
      attempt.signal.throwIfAborted();
      const instance = new Instance(record, this.#environment, generation);
      this.#owned.add(instance);
      scope.instances.set(record, instance);
      const { lifetime } = instance;
      const { signal } = lifetime;
      preparing.add(lifetime);
      try {
        await instance.prepare(scope);
      } catch (error) {
        if (!isCancellationReason(signal, error)) this.#recordFailure('prepare', record, error);
        attempt.abort(error);
        throw error;
      } finally {
        preparing.delete(lifetime);
      }
    };
    try {
      // Recovery still joins the actual setup through its Lifetime.
      await waitForResult(attempt.signal, () => {
        for (const record of records) ready.set(record, prepare(record));
        return Promise.all(ready.values());
      });
    } finally {
      transition.attempt = undefined;
      attempt[Symbol.dispose]();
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
        ? { phase: 'stopped' as const }
        : { phase: 'running' as const, instances }),
    });
    if (instances) this.#publish(instances, prepared.candidates);
    return this.#result(prepared.affected);
  }

  #publish(instances: InstallationValues<Instance>, records: ReadonlyArray<InstallationRecord>) {
    for (const record of records) instances.get(record)!.publications.commit();
  }

  #advance(next: NextCommittedState, failure?: ErrorSnapshot) {
    const previous = this.#requireHealthy();
    const revision = previous.revision + 1;
    this.#state = Object.freeze({ ...next, revision });
    this.#lastTransitionFailure = failure;
    // Identity projections must be current before invalidation can reenter the Host.
    if (next.phase === 'quarantined') {
      for (const { id, origin, status } of next.graph.installations)
        next.graph.byId.get(id)!.projectFrom({ status, origin });
      this.#drafts.close(revision);
      this.#plans.invalidate(quarantinedHost(revision));
    } else {
      this.#plans.invalidate(stalePlan(revision - 1, revision));
    }
  }

  // Nothing healthy can be promised any more. Everything still owned is released as far as its
  // consumers allow, and the failures so far become the evidence.
  #quarantine() {
    const previous = this.#requireHealthy();
    const owned = [...this.#owned];
    const failures = new FailureGroup(quarantineFailureMessage);
    batchSnapshotNotifications(() => {
      for (const { lifetime } of owned) lifetime.block();
      this.#advance({
        phase: 'quarantined',
        failures,
        groups: previous.groups,
        graph: projectQuarantinedGraph(previous),
      });
      const settled = this.#releases.release(owned);
      const transition = this.#transition;
      // The releases start first, so a running setup hears of its own shutdown, not of this wait.
      if (transition) void Promise.resolve().then(() => transition.attempt?.abort());
      else {
        this.#failures = [];
        const affected = installationIds(owned.map(({ installation }) => installation));
        void settled.then(() => {
          this.reportError(this.#quarantineReport('release', affected));
          this.#sealObservationsWhenComplete();
        });
      }
      // Reading an error property can call into the Host, which must already describe the quarantine.
      this.#diagnostics.invalidate();
      failures.append(this.#failures!);
      this.#notify();
    });
  }

  #releaseFailed(installation: InstallationRecord, reason: unknown) {
    if (!this.#isQuarantined()) this.#quarantine();
    const failure = new RecordedFailure(reason);
    this.#recordFailure('release', installation, reason, failure);
    return failure.snapshot;
  }

  #recordFailure(
    phase: 'prepare' | 'release',
    installation: InstallationRecord,
    reason: unknown,
    recorded = reason,
  ) {
    if (this.#state.phase === 'quarantined') {
      this.#state.failures.append([recorded]);
      this.#notify();
    }
    if (this.#failures) this.#failures.push(reason);
    else
      this.reportError(
        this.#transitionError(
          'Execution failed after Host quarantine',
          reason,
          'quarantined',
          phase,
          [installation.id],
        ),
      );
  }

  #quarantineReport(phase: FailurePhase, affected: ReadonlyArray<string>) {
    const cause = new AggregateError(this.#failures!, quarantineFailureMessage);
    this.#failures = undefined;
    return this.#transitionError(
      'Host is quarantined after execution could not establish a healthy state',
      cause,
      'quarantined',
      phase,
      affected,
    );
  }

  #transitionError(
    message: string,
    cause: unknown,
    outcome: 'restored' | 'quarantined',
    phase: FailurePhase,
    affectedInstallations: ReadonlyArray<string>,
  ) {
    const code = outcome === 'restored' ? transitionFailedCode : hostQuarantinedCode;
    const stateRevision = this.#state.revision;
    return new DougongError(code, message, {
      cause,
      details: { outcome, phase, stateRevision, affectedInstallations },
    });
  }

  #result(affected: Iterable<InstallationRecord>): ApplyResult {
    return Object.freeze({
      stateRevision: this.#state.revision,
      affectedInstallations: installationIds(affected),
    });
  }

  #isQuarantined(): boolean {
    return this.#state.phase === 'quarantined';
  }

  #requireHealthy(): HealthyState {
    const state = this.#state;
    if (state.phase === 'quarantined') throw quarantinedHost(state.revision);
    return state;
  }

  #busyTransition() {
    return new DougongError(hostBusyCode, 'Another Host transition is in progress', {
      details: { outcome: 'rejected', stateRevision: this.#state.revision },
    });
  }

  #instanceChanged(instance: Instance) {
    if (instance.lifetime.phase === 'disposed') this.#owned.delete(instance);
    this.#instances.invalidate();
    this.#sealObservationsWhenComplete();
  }

  #notify() {
    batchSnapshotNotifications(() => {
      this.#diagnostics.invalidate();
      this.#plans.publish();
    });
    this.#sealObservationsWhenComplete();
  }

  // After quarantine the views only follow late releases. They end with the last one, once its
  // failure has been reported.
  #sealObservationsWhenComplete() {
    if (!this.#observing || !this.#isQuarantined() || this.#failures || this.#owned.size) return;
    this.#observing = false;
    // The enclosing notification batch must deliver its final snapshot before subscriptions detach.
    void Promise.resolve().then(() => {
      this.#contributions.sealHostViews();
      this.#diagnostics[Symbol.dispose]();
      this.#instances[Symbol.dispose]();
    });
  }
}
