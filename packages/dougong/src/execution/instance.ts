import type { Readable } from '@dougongjs/reactive';
import type { Declaration } from '../composition/edits.js';
import { DougongError } from '../errors.js';
import { Lifetime, register, type LifetimeContext } from '../lifetime/lifetime.js';
import type {
  ContributionView,
  InstanceMetadata,
  Logger,
  PluginContext,
} from '../plugin/context.js';
import type { AnyPlugin } from '../plugin/plugin.js';
import type { Contributions, Publication } from './contributions.js';
import { emit, type Listener } from './events.js';
import type { HostLogRecord, HostOptions, InstanceSnapshot } from './host.js';

// By the id of the Installation, in declaration order.
export type Instances = ReadonlyMap<string, Instance>;

// What an Instance needs from its Host.
export interface InstanceEnvironment {
  readonly hostName: string;
  readonly log: HostOptions['log'];
  readonly report: (installation: string, error: unknown) => void;
  // The Instances that others can use at the moment.
  readonly available: Readable<Instances>;
  readonly contributions: (point: string) => Contributions;
  readonly isCommitted: (instance: Instance) => boolean;
}

// One execution of an Installation, from its setup until it has released everything.
export class Instance {
  readonly id: string;
  readonly generation: number;
  readonly lifetime: Lifetime;
  // What it offers to others, by Contract. They reach it only through an available Instance.
  readonly services = new Map<string, unknown>();
  readonly contributions = new Map<string, Map<string, Publication>>();
  readonly listeners = new Map<string, Set<Listener>>();
  readonly #environment: InstanceEnvironment;
  readonly #providers = new Set<Instance>();
  readonly #consumers = new Set<Instance>();
  #borrowed = 0;
  #released: Promise<boolean> | undefined;

  constructor(id: string, generation: number, environment: InstanceEnvironment) {
    this.id = id;
    this.generation = generation;
    this.lifetime = new Lifetime(`${id}@${generation}`, (error) => environment.report(id, error));
    this.#environment = environment;
  }

  // Someone is using what this Instance owns, so no command may stop it.
  get busy() {
    return this.#borrowed > 0;
  }

  setup(
    { plugin, configuration }: Declaration,
    providerOf: (contract: string) => Instance | undefined,
  ): Promise<void> {
    return this.lifetime.track(async () => {
      const context = this.#context(plugin, providerOf);
      // Its own copy, so nothing this execution changes reaches the next one.
      const output = await plugin.setup(context as never, structuredClone(configuration) as never);
      const services = (output ?? {}) as Readonly<Record<string, unknown>>;
      for (const [alias, { id: contract }] of Object.entries(plugin.provides ?? {})) {
        if (!(alias in services))
          throw new DougongError(
            'PROVIDES_INVALID',
            `The setup of '${plugin.name}' did not return '${alias}'`,
            { details: { contract, installations: [this.id] } },
          );
        this.services.set(contract, services[alias]);
      }
    });
  }

  // Lends out something this Instance owns. If the borrower returns a Promise, the loan lasts until
  // it settles, and the Lifetime that owns the thing waits for it.
  borrow<Result>(owner: LifetimeContext, use: () => Result): Result {
    this.#borrowed++;
    const end = () => {
      this.#borrowed--;
    };
    let result: Result;
    try {
      result = use();
    } catch (error) {
      end();
      throw error;
    }
    if (!(result instanceof Promise)) {
      end();
      return result;
    }
    const joined = owner.signal.aborted ? result : owner.track(() => result);
    return joined.finally(end) as Result;
  }

  // Stops the consumers first. Resolves to false if one of them still holds something, because it
  // may still use this Instance. Rejects if this Instance could not release everything.
  release(): Promise<boolean> {
    return (this.#released ??= this.#release());
  }

  snapshot(): InstanceSnapshot {
    return {
      installation: this.id,
      generation: this.generation,
      lifetime: this.lifetime.snapshot(),
    };
  }

  async #release() {
    const consumers = Array.from(this.#consumers, (consumer) =>
      consumer.release().catch(() => false),
    );
    if ((await Promise.all(consumers)).includes(false)) return false;
    await this.lifetime.dispose();
    for (const provider of this.#providers) provider.#consumers.delete(this);
    return true;
  }

  #context(
    { name, requires = {} }: AnyPlugin,
    providerOf: (contract: string) => Instance | undefined,
  ): PluginContext {
    const { hostName, contributions } = this.#environment;
    const dependencies: Record<string, unknown> = {};
    for (const [alias, { kind, id }] of Object.entries(requires))
      dependencies[alias] =
        kind === 'extensionPoint' ? this.#view(id) : this.#bind(id, providerOf(id));
    const metadata: InstanceMetadata = Object.freeze({
      hostName,
      installationId: this.id,
      pluginName: name,
      generation: this.generation,
    });
    return {
      dependencies: dependencies as PluginContext['dependencies'],
      lifetime: this.lifetime,
      events: {
        on: ({ id }, receive, owner = this.lifetime) => this.#listen(id, { owner, receive }),
        emit: ({ id }, ...[payload]) => this.#emit(id, payload),
      },
      contributions: {
        add: ({ id }, key, value, owner = this.lifetime) =>
          contributions(id).add(this, key, value, owner),
      },
      logger: this.#logger(metadata),
      metadata,
    };
  }

  #bind(contract: string, provider: Instance | undefined) {
    if (!provider) return undefined;
    this.#providers.add(provider);
    provider.#consumers.add(this);
    return provider.services.get(contract);
  }

  // The view that everyone shares, except that these subscriptions belong to this Instance.
  #view(point: string): ContributionView<unknown> {
    const { view } = this.#environment.contributions(point);
    return {
      ...view,
      subscribe: (listener) =>
        register(this.lifetime, () =>
          view.subscribe(() => {
            try {
              listener();
            } catch (error) {
              this.#environment.report(this.id, error);
            }
          }),
        ),
    };
  }

  #listen(event: string, listener: Listener) {
    const listeners = this.listeners.get(event) ?? new Set();
    return register(listener.owner, () => {
      this.listeners.set(event, listeners);
      listeners.add(listener);
      return () => listeners.delete(listener);
    });
  }

  async #emit(event: string, payload: unknown) {
    if (!this.#environment.isCommitted(this))
      throw new DougongError(
        'INSTANCE_NOT_RUNNING',
        `'${this.id}' can only emit '${event}' while it is running`,
        { details: { contract: event, installations: [this.id] } },
      );
    await emit(this.#environment.available, event, payload);
  }

  #logger(instance: InstanceMetadata): Logger {
    const write =
      (level: HostLogRecord['level']) =>
      (message: unknown, ...details: unknown[]) =>
        this.#environment.log?.({ level, message, details, instance });
    return {
      debug: write('debug'),
      info: write('info'),
      warn: write('warn'),
      error: write('error'),
    };
  }
}
