import type { ScheduleDeadline } from '../primitives/deadline.js';
import type { CancellationSignal } from '../primitives/cancellation.js';
import { DougongError, isCancellationReason } from '../errors/dougong-error.js';
import type { HostOptions } from './host-api.js';
import type { EventHub } from '../events/event-hub.js';
import type { ContributionRegistry } from '../contributions/contribution-registry.js';
import { Lifetime } from '../lifetime/lifetime.js';
import { type ReleaseFailure } from '../lifetime/release-failure.js';
import type { InstallationSet, InstallationTable } from '../composition/installation-graph.js';
import type { InstallationRecord } from '../composition/installation.js';
import type { InstanceSnapshot } from '../inspection/diagnostics.js';
import type { InstanceContext, PluginContractDescriptor } from '../composition/plugin.js';
import { plainRecordEntries } from '../primitives/data-capture.js';
import type { Awaitable } from '../lifetime/resource.js';
import { createScopedLogger } from './scoped-logger.js';

export interface PreparationScope extends InstallationSet {
  readonly instances: InstallationTable<Instance>;
}

export interface InstanceEnvironment {
  readonly hostName: string;
  readonly log: HostOptions['log'];
  readonly events: EventHub;
  readonly contributions: ContributionRegistry;
  readonly shutdownDeadline: ScheduleDeadline | undefined;
  readonly report: (error: unknown) => void;
  readonly joinedFailure: (failure: ReleaseFailure) => void;
  readonly unjoinedFailure: (instance: Instance, failure: ReleaseFailure) => void;
  readonly changed: (instance: Instance) => void;
}

interface ServiceBindings {
  readonly values: ReadonlyMap<string, unknown>;
  consumers?: Set<Instance>;
}

const noConsumers = Object.freeze([]);

export class Instance {
  readonly installation: InstallationRecord;
  readonly generation: number;
  readonly lifetime: Lifetime;
  readonly #environment: InstanceEnvironment;
  #services: ServiceBindings | undefined;
  #snapshot: InstanceSnapshot | undefined;

  constructor(
    installation: InstallationRecord,
    environment: InstanceEnvironment,
    generation: number,
  ) {
    this.installation = installation;
    this.generation = generation;
    this.#environment = environment;
    this.lifetime = new Lifetime({
      label: `${installation.id}@${generation}`,
      report: environment.report,
      joinedFailure: environment.joinedFailure,
      unjoinedFailure: (failure) => environment.unjoinedFailure(this, failure),
      changed: () => environment.changed(this),
      shutdownDeadline: environment.shutdownDeadline,
    });
  }

  get snapshot(): InstanceSnapshot {
    const lifetime = this.lifetime.snapshot();
    if (this.#snapshot?.lifetime !== lifetime)
      this.#snapshot = Object.freeze({
        installation: this.installation.id,
        generation: this.generation,
        lifetime,
      });
    return this.#snapshot!;
  }

  // A peer can cancel the layer synchronously. Enter setup in the same turn
  // as binding so it never starts with a closed Lifetime.
  prepare(scope: PreparationScope): Promise<void> {
    this.lifetime.signal.throwIfAborted();
    const declaration = scope.declarations.get(this.installation)!;
    const { contracts, setup } = declaration.plugin;
    const dependencies = this.#resolveDependencies(scope, contracts);
    const environment = this.#environment;
    const metadata = Object.freeze({
      hostName: environment.hostName,
      installationId: this.installation.id,
      pluginName: contracts.name,
      generation: this.generation,
      groupId: this.installation.groupId,
    });
    const context: InstanceContext = Object.freeze({
      dependencies,
      lifetime: this.lifetime.createContext(),
      events: environment.events.scope(this.lifetime),
      contributions: environment.contributions.scope(this.lifetime, this.installation.id),
      metadata,
      logger: createScopedLogger(environment.log, metadata, this.lifetime),
    });
    return this.lifetime.track(async (signal) => {
      const output = await setup(context, declaration.configuration);
      signal.throwIfAborted();
      this.#provide(output, signal, contracts.provides);
    });
  }

  #resolveDependencies(
    { graph, instances }: PreparationScope,
    { requires }: PluginContractDescriptor,
  ) {
    const dependencies: Record<string, unknown> = Object.create(null);
    for (const { alias, id: contract, kind } of requires) {
      if (kind === 'extensionPoint') {
        dependencies[alias] = this.#environment.contributions.view(contract, this.lifetime);
      } else {
        const provider = graph.providerOf(contract);
        dependencies[alias] = provider
          ? instances.get(provider)!.#bindService(contract, this)
          : undefined;
      }
    }
    return Object.freeze(dependencies);
  }

  // Setup output is plugin data: capture the declared aliases once, then publish them together.
  #provide(
    output: unknown,
    signal: CancellationSignal,
    provides: PluginContractDescriptor['provides'],
  ) {
    const invalidOutput = (message: string, options?: ErrorOptions) =>
      new DougongError('PROVIDES_INVALID', message, {
        ...options,
        details: { installation: this.installation.id },
      });
    if (!provides.length) {
      if (output !== undefined)
        throw invalidOutput('Plugin without provisions must return undefined');
      return;
    }
    let unclaimed: Map<string, unknown>;
    try {
      unclaimed = new Map(plainRecordEntries(output, 'Provided Services'));
    } catch (cause) {
      if (isCancellationReason(signal, cause)) throw signal.reason;
      throw invalidOutput('Plugin returned invalid or unreadable provided Services', { cause });
    }
    let missing: string | undefined;
    const services = new Map<string, unknown>();
    for (const { alias, id } of provides) {
      const value = unclaimed.get(alias);
      if (unclaimed.delete(alias)) services.set(id, value);
      else missing ??= alias;
    }
    if (unclaimed.size)
      throw invalidOutput(`Plugin provided undeclared Service '${unclaimed.keys().next().value}'`);
    if (missing !== undefined) throw invalidOutput('Plugin did not provide ' + missing);
    // A getter may cancel the attempt. Finish validating its result before deciding to publish.
    signal.throwIfAborted();
    this.#services = { values: services };
    void this.lifetime.settled.then((failure) => {
      if (!failure) this.#services = undefined;
    });
  }

  captureConsumers(): readonly Instance[] {
    const consumers = this.#services?.consumers;
    return consumers?.size ? [...consumers] : noConsumers;
  }

  #bindService(serviceId: string, consumer: Instance) {
    const services = this.#services!;
    const consumers = (services.consumers ??= new Set<Instance>());
    if (!consumers.has(consumer)) {
      consumers.add(consumer);
      // Only successful disposal discharges this generation's dependency on the provider.
      void consumer.lifetime.settled.then((failure) => {
        if (!failure) consumers.delete(consumer);
      });
    }
    return services.values.get(serviceId);
  }

  use<T, Result>(serviceId: string, callback: (value: T) => Awaitable<Result>) {
    return this.lifetime.borrow(() => callback(this.#services!.values.get(serviceId) as T));
  }

  useSync<T, Result>(serviceId: string, callback: (value: T) => Result) {
    return this.lifetime.borrowSync(() => callback(this.#services!.values.get(serviceId) as T));
  }
}
