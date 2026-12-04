import type { ContractRegistryWriter } from "../contracts/contract-registry.js";
import { DougongError, providesInvalidCode } from "../errors/dougong-error.js";
import type { HostLogRecord } from "./host-api.js";
import type { EventHub } from "../events/event-hub.js";
import type { ContributionRegistry } from "../contributions/contribution-registry.js";
import { Lifetime, type ReleaseFailure } from "../lifetime/lifetime.js";
import type { InstallationGraph } from "../composition/installation-graph.js";
import type {
  InstallationRecord,
  ResolvedInstallationDeclaration,
} from "../composition/installation.js";
import type { InstanceContext } from "../composition/plugin.js";
import { capturePlainRecord } from "../primitives/record.js";
import type { Awaitable } from "../lifetime/resource.js";
import { createScopedLogger } from "./scoped-logger.js";

export interface PreparationScope {
  readonly graph: InstallationGraph;
  readonly instances: Map<InstallationRecord, Instance>;
}

export interface InstanceEnvironment {
  readonly hostName: string;
  readonly log: (record: HostLogRecord) => unknown;
  readonly events: EventHub;
  readonly contributions: ContributionRegistry;
  readonly shutdownTimeoutMilliseconds: number | undefined;
  readonly report: (error: unknown) => void;
  readonly releaseFailed: (instance: Instance, failure: ReleaseFailure) => void;
  readonly changed: (instance: Instance) => void;
}

// A candidate generation's contract claims commit or discard together; cancellation spans its layer.
export interface InstanceStartup {
  readonly generation: number;
  readonly contracts: ContractRegistryWriter;
  readonly signal: AbortSignal;
}

export class Instance {
  readonly installation: InstallationRecord;
  readonly #declaration: ResolvedInstallationDeclaration;
  readonly generation: number;
  readonly lifetime: Lifetime;
  readonly settled: Promise<void>;
  readonly #environment: InstanceEnvironment;
  readonly #contracts: ContractRegistryWriter;
  readonly #services = new Map<string, unknown>();
  readonly #consumers = new Set<Instance>();

  get consumers(): ReadonlySet<Instance> {
    return this.#consumers;
  }

  constructor(
    installation: InstallationRecord,
    declaration: ResolvedInstallationDeclaration,
    environment: InstanceEnvironment,
    startup: InstanceStartup,
  ) {
    this.installation = installation;
    this.#declaration = declaration;
    this.generation = startup.generation;
    this.#environment = environment;
    this.#contracts = startup.contracts;
    this.lifetime = new Lifetime({
      label: `${installation.id}@${startup.generation}`,
      report: environment.report,
      releaseFailed: (failure) => environment.releaseFailed(this, failure),
      changed: () => environment.changed(this),
      startupSignal: startup.signal,
      shutdownTimeoutMilliseconds: environment.shutdownTimeoutMilliseconds,
    });
    this.settled = Object.freeze(this.lifetime.settled.then(() => this.#services.clear()));
    void this.settled.catch(() => undefined);
  }

  // Binding throws synchronously so a failed binding cancels its layer peers before they bind.
  prepare(scope: PreparationScope): Promise<void> {
    this.lifetime.signal.throwIfAborted();
    return this.#setup(this.#resolveDependencies(scope));
  }

  async #setup(dependencies: Readonly<Record<string, unknown>>) {
    const signal = this.lifetime.signal;
    const environment = this.#environment;
    const metadata = Object.freeze({
      hostName: environment.hostName,
      installationId: this.installation.id,
      pluginName: this.#declaration.plugin.contracts.name,
      generation: this.generation,
      groupId: this.installation.groupId,
    });
    const remember = this.#contracts.remember.bind(this.#contracts);
    const context: InstanceContext = Object.freeze({
      dependencies,
      lifetime: this.lifetime.handle,
      events: environment.events.scope(this.lifetime, remember),
      contributions: environment.contributions.scope(this.lifetime, this.installation.id, remember),
      metadata,
      logger: createScopedLogger(environment.log, metadata, this.lifetime),
    });
    const { setup } = this.#declaration.plugin;
    const output = await this.lifetime.run(() => setup(context, this.#declaration.configuration));
    signal.throwIfAborted();
    this.#provide(output, signal);
  }

  // Services bind to the providers of this generation; each ExtensionPoint view is leased by this Lifetime.
  #resolveDependencies({ graph, instances }: PreparationScope) {
    const dependencies: Record<string, unknown> = Object.create(null);
    for (const binding of graph.dependenciesFor(this.installation)) {
      const { alias } = binding;
      if ("point" in binding) {
        dependencies[alias] = this.#environment.contributions
          .store(binding.point)
          .view(this.lifetime);
      } else {
        const { contract, provider } = binding;
        dependencies[alias] = provider
          ? instances.get(provider)!.#bindService(contract, this)
          : undefined;
      }
    }
    return Object.freeze(dependencies);
  }

  // Setup output is plugin data: capture the declared aliases once, then publish them together.
  #provide(output: unknown, signal: AbortSignal) {
    const { provides } = this.#declaration.plugin.contracts;
    const invalidOutput = (message: string, options?: ErrorOptions) =>
      new DougongError(providesInvalidCode, message, {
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
      void consumer.settled.then(
        () => this.#consumers.delete(consumer),
        () => undefined,
      );
    }
    return this.#services.get(serviceId);
  }

  use<T, Result>(serviceId: string, callback: (value: T) => Awaitable<Result>) {
    return this.lifetime.borrow(() => callback(this.#services.get(serviceId) as T));
  }
}
