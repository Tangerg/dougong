import type { ScheduleDeadline } from "../primitives/deadline.js";
import type { CancellationSignal } from "../primitives/cancellation.js";
import { DougongError } from "../errors/dougong-error.js";
import type { HostOptions } from "./host-api.js";
import type { EventHub } from "../events/event-hub.js";
import type { ContributionRegistry } from "../contributions/contribution-registry.js";
import { Lifetime } from "../lifetime/lifetime.js";
import { type ReleaseFailure } from "../lifetime/release-failure.js";
import type { InstallationSet, InstallationTable } from "../composition/installation-graph.js";
import type {
  InstallationRecord,
  ResolvedInstallationDeclaration,
} from "../composition/installation.js";
import type { InstanceContext, PluginContractDescriptor } from "../composition/plugin.js";
import { capturePlainRecord } from "../primitives/record.js";
import type { Awaitable } from "../lifetime/resource.js";
import { createScopedLogger } from "./scoped-logger.js";

export interface PreparationScope extends InstallationSet {
  readonly instances: InstallationTable<Instance>;
}

export interface InstanceEnvironment {
  readonly hostName: string;
  readonly log: HostOptions["log"];
  readonly events: EventHub;
  readonly contributions: ContributionRegistry;
  readonly shutdownDeadline: ScheduleDeadline | undefined;
  readonly report: (error: unknown) => void;
  readonly joinedFailure: (failure: ReleaseFailure) => void;
  readonly unjoinedFailure: (instance: Instance, failure: ReleaseFailure) => void;
  readonly changed: (instance: Instance) => void;
}

export class Instance {
  readonly installation: InstallationRecord;
  readonly generation: number;
  readonly lifetime: Lifetime;
  readonly #environment: InstanceEnvironment;
  readonly #services = new Map<string, unknown>();
  readonly #consumers = new Set<Instance>();

  get consumers(): ReadonlySet<Instance> {
    return this.#consumers;
  }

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
    void this.lifetime.settled.then((failure) => {
      if (!failure) this.#services.clear();
    });
  }

  // Binding throws synchronously so a failed binding cancels its layer peers before they bind.
  prepare(scope: PreparationScope): Promise<void> {
    this.lifetime.signal.throwIfAborted();
    const declaration = scope.declarations.get(this.installation)!;
    return this.#setup(declaration, this.#resolveDependencies(scope, declaration.plugin.contracts));
  }

  async #setup(
    declaration: ResolvedInstallationDeclaration,
    dependencies: Readonly<Record<string, unknown>>,
  ) {
    const signal = this.lifetime.signal;
    const environment = this.#environment;
    const metadata = Object.freeze({
      hostName: environment.hostName,
      installationId: this.installation.id,
      pluginName: declaration.plugin.contracts.name,
      generation: this.generation,
      groupId: this.installation.groupId,
    });
    const context: InstanceContext = Object.freeze({
      dependencies,
      lifetime: this.lifetime.handle,
      events: environment.events.scope(this.lifetime),
      contributions: environment.contributions.scope(this.lifetime, this.installation.id),
      metadata,
      logger: createScopedLogger(environment.log, metadata, this.lifetime),
    });
    const { contracts, setup } = declaration.plugin;
    const output = await this.lifetime.run(() => setup(context, declaration.configuration));
    signal.throwIfAborted();
    this.#provide(output, signal, contracts.provides);
  }

  // Services bind to the providers of this generation; each ExtensionPoint view is leased by this Lifetime.
  #resolveDependencies(
    { graph, instances }: PreparationScope,
    { requires }: PluginContractDescriptor,
  ) {
    const dependencies: Record<string, unknown> = Object.create(null);
    for (const { alias, id: contract, kind } of requires) {
      if (kind === "extensionPoint") {
        dependencies[alias] = this.#environment.contributions.store(contract).view(this.lifetime);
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
    provides: PluginContractDescriptor["provides"],
  ) {
    const invalidOutput = (message: string, options?: ErrorOptions) =>
      new DougongError("PROVIDES_INVALID", message, {
        ...options,
        details: { installation: this.installation.id },
      });
    if (!provides.length) {
      if (output !== undefined)
        throw invalidOutput("Plugin without provisions must return undefined");
      return;
    }
    let values: Readonly<Record<string, unknown>>;
    try {
      values = capturePlainRecord(output, "Provided Services", {
        fields: new Set(provides.map(({ alias }) => alias)),
      });
    } catch (cause) {
      throw invalidOutput("Plugin returned invalid or unreadable provided Services", { cause });
    }
    signal.throwIfAborted();
    for (const { alias } of provides) {
      if (!Object.hasOwn(values, alias)) throw invalidOutput("Plugin did not provide " + alias);
    }
    for (const { alias, id } of provides) this.#services.set(id, values[alias]);
  }

  #bindService(serviceId: string, consumer: Instance) {
    if (!this.#consumers.has(consumer)) {
      this.#consumers.add(consumer);
      // Only successful disposal discharges this generation's dependency on the provider.
      void consumer.lifetime.settled.then((failure) => {
        if (!failure) this.#consumers.delete(consumer);
      });
    }
    return this.#services.get(serviceId);
  }

  use<T, Result>(serviceId: string, callback: (value: T) => Awaitable<Result>) {
    return this.lifetime.borrow(() => callback(this.#services.get(serviceId) as T));
  }

  useSync<T, Result>(serviceId: string, callback: (value: T) => Result) {
    return this.lifetime.borrowSync(() => callback(this.#services.get(serviceId) as T));
  }
}
