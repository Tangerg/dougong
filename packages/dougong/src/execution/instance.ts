import type { ContractRegistryWriter } from "../contracts/contract-registry.js";
import { requiredContract } from "../contracts/contracts.js";
import { DougongError, providesInvalidCode, serviceUnavailableCode } from "../contracts/errors.js";
import type { HostLogRecord } from "./host-api.js";
import type { EventHub } from "../events/event-hub.js";
import type { ContributionRegistry } from "../contributions/contribution-registry.js";
import { Lifetime, type ReleaseFailure } from "../lifetime/lifetime.js";
import type { InstallationGraph } from "../composition/installation-graph.js";
import type { InstallationRecord, InstallationDeclaration } from "../composition/installation.js";
import type { InstanceContext } from "../composition/plugin.js";
import { capturePlainRecord } from "../primitives/record.js";
import type { Awaitable, ResourceAuthority } from "../contracts/resource.js";
import { ScopedLogger } from "./scoped-logger.js";

// One generation's actual bindings: release must follow these, not a candidate graph or another
// generation that happens to share an Installation id.
export interface ExecutionScope {
  readonly graph: InstallationGraph;
  readonly instances: ReadonlyMap<InstallationRecord, Instance>;
}

export interface InstanceEnvironment {
  readonly resourceAuthority: ResourceAuthority;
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
  readonly declaration: InstallationDeclaration;
  readonly generation: number;
  readonly lifetime: Lifetime;
  readonly settled: Promise<void>;
  readonly #environment: InstanceEnvironment;
  readonly #contracts: ContractRegistryWriter;
  readonly #services = new Map<string, unknown>();

  constructor(
    installation: InstallationRecord,
    declaration: InstallationDeclaration,
    environment: InstanceEnvironment,
    startup: InstanceStartup,
  ) {
    this.installation = installation;
    this.declaration = declaration;
    this.generation = startup.generation;
    this.#environment = environment;
    this.#contracts = startup.contracts;
    this.lifetime = new Lifetime({
      resourceAuthority: environment.resourceAuthority,
      label: `${installation.id}@${startup.generation}`,
      report: environment.report,
      releaseFailed: (failure) => environment.releaseFailed(this, failure),
      changed: () => environment.changed(this),
      startupSignal: startup.signal,
      ...(environment.shutdownTimeoutMilliseconds === undefined
        ? {}
        : { shutdownTimeoutMilliseconds: environment.shutdownTimeoutMilliseconds }),
    });
    this.settled = Object.freeze(this.lifetime.settled.then(() => this.#services.clear()));
    void this.settled.catch(() => undefined);
  }

  // Binding throws synchronously so a failed binding cancels its layer peers before they bind.
  prepare(scope: ExecutionScope, configuration: unknown): Promise<void> {
    AbortSignal.prototype.throwIfAborted.call(this.lifetime.signal);
    return this.#setup(this.#resolveDependencies(scope), configuration);
  }

  async #setup(dependencies: Readonly<Record<string, unknown>>, configuration: unknown) {
    const signal = this.lifetime.signal;
    const environment = this.#environment;
    const metadata = Object.freeze({
      hostName: environment.hostName,
      installationId: this.installation.id,
      pluginName: this.declaration.plugin.name,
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
      logger: new ScopedLogger(environment.log, metadata, this.lifetime).handle,
    });
    const { setup } = this.declaration.plugin;
    const { value: output } = await this.lifetime.run(() => setup(context, configuration));
    AbortSignal.prototype.throwIfAborted.call(signal);
    this.#provide(output, signal);
  }

  // Services bind to the providers of this generation; each ExtensionPoint view is leased by this Lifetime.
  #resolveDependencies({ graph, instances }: ExecutionScope) {
    const dependencies: Record<string, unknown> = Object.create(null);
    for (const [alias, requirement] of Object.entries(this.declaration.plugin.requires)) {
      if (requirement.kind === "extensionPoint") {
        dependencies[alias] = this.#environment.contributions.view(requirement, this.lifetime);
        continue;
      }
      const contract = requiredContract(requirement).id;
      const provider = graph.providers.get(contract);
      dependencies[alias] = provider ? instances.get(provider)?.read(contract) : undefined;
    }
    return Object.freeze(dependencies);
  }

  // Setup output is plugin data: capture the declared aliases once, then publish them together.
  #provide(output: unknown, signal: AbortSignal) {
    const entries = Object.entries(this.declaration.plugin.provides);
    const invalidOutput = (message: string, options?: ErrorOptions) =>
      new DougongError(providesInvalidCode, message, {
        ...options,
        details: { installation: this.installation.id },
      });
    if (!entries.length) {
      if (output !== undefined)
        throw invalidOutput("Plugin without provisions must return undefined");
      return;
    }
    let values: Readonly<Record<string, unknown>>;
    try {
      values = capturePlainRecord(output, "Provided Services", {
        fields: new Set(entries.map(([alias]) => alias)),
      });
    } catch (cause) {
      throw invalidOutput("Plugin returned invalid or unreadable provided Services", { cause });
    }
    AbortSignal.prototype.throwIfAborted.call(signal);
    for (const [alias] of entries) {
      if (!Object.hasOwn(values, alias)) throw invalidOutput("Plugin did not provide " + alias);
    }
    for (const [alias, token] of entries) this.#services.set(token.id, values[alias]);
  }

  read(serviceId: string): unknown {
    if (!this.#services.has(serviceId))
      throw new DougongError(serviceUnavailableCode, "Service has not been prepared: " + serviceId);
    return this.#services.get(serviceId);
  }

  use<T, Result>(serviceId: string, callback: (value: T) => Awaitable<Result>) {
    return this.lifetime.borrow(() => callback(this.read(serviceId) as T));
  }
}
