import type { Declaration } from '../composition/edits.js';
import { DougongError } from '../errors.js';
import { Lifetime, register, type LifetimeContext } from '../lifetime/lifetime.js';
import type {
  Borrowed,
  ContributionView,
  InstanceMetadata,
  Logger,
  PluginContext,
} from '../plugin/context.js';
import type { Contributions, Publication } from './contributions.js';
import { emit, type Listener } from './events.js';
import type { HostLogRecord, HostOptions, InstanceSnapshot } from './host.js';

export type Instances = ReadonlyMap<string, Instance>;

export interface InstanceEnvironment {
  readonly hostName: string;
  readonly log: HostOptions['log'];
  readonly report: (installation: string, error: unknown) => void;
  readonly available: () => Instances;
  readonly contributions: Contributions;
  readonly isCommitted: (instance: Instance) => boolean;
}

export class Instance {
  readonly id: string;
  readonly generation: number;
  readonly providers: ReadonlyMap<string, Instance>;
  readonly lifetime: Lifetime;
  readonly services = new Map<string, unknown>();
  readonly contributions = new Map<string, Publication>();
  readonly listeners = new Map<string, Set<Listener>>();
  readonly #declaration: Declaration;
  readonly #environment: InstanceEnvironment;
  #borrowed = 0;

  constructor(
    id: string,
    generation: number,
    declaration: Declaration,
    providers: ReadonlyMap<string, Instance>,
    environment: InstanceEnvironment,
  ) {
    this.id = id;
    this.generation = generation;
    this.providers = providers;
    this.lifetime = new Lifetime(`${id}@${generation}`, (error) => environment.report(id, error));
    this.#declaration = declaration;
    this.#environment = environment;
  }

  get isBorrowed() {
    return this.#borrowed > 0;
  }

  setup(): Promise<void> {
    const { plugin, copyConfiguration } = this.#declaration;
    return this.lifetime.track(async () => {
      const context = this.#context();
      const output = await plugin.setup(context as never, copyConfiguration() as never);
      const services = (output ?? {}) as Readonly<Record<string, unknown>>;
      for (const { alias, id: contract } of plugin.provides) {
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

  borrow<Result>(owner: LifetimeContext, use: () => Result): Borrowed<Result> {
    this.#borrowed++;
    const end = () => {
      this.#borrowed--;
    };
    let result: Borrowed<Result>;
    try {
      result = adopt(use());
    } catch (error) {
      end();
      throw error;
    }
    if (!(result instanceof Promise)) {
      end();
      return result;
    }
    const { signal } = owner;
    const ownerWaits = signal !== this.lifetime.signal && !signal.aborted;
    const work = () => (ownerWaits ? owner.track(() => result) : result);
    return this.lifetime.track(work).finally(end) as Borrowed<Result>;
  }

  snapshot(): InstanceSnapshot {
    return {
      installation: this.id,
      generation: this.generation,
      lifetime: this.lifetime.snapshot(),
    };
  }

  #context(): PluginContext {
    const { hostName, contributions } = this.#environment;
    const { name, requires } = this.#declaration.plugin;
    const dependencies = Object.fromEntries(
      requires.map(({ alias, kind, id }) => [
        alias,
        kind === 'extensionPoint' ? this.#view(id) : this.providers.get(id)?.services.get(id),
      ]),
    );
    const { signal, defer, child, track, spawn } = this.lifetime;
    const metadata: InstanceMetadata = Object.freeze({
      hostName,
      installationId: this.id,
      pluginName: name,
      generation: this.generation,
    });
    return {
      dependencies: dependencies as PluginContext['dependencies'],
      lifetime: { signal, defer, child, track, spawn },
      events: {
        on: ({ id }, receive, owner = this.lifetime) => this.#listen(id, { owner, receive }),
        emit: ({ id }, ...[payload]) => this.#emit(id, payload),
      },
      contributions: {
        add: ({ id }, key, value, owner = this.lifetime) =>
          contributions.add(this, id, key, value, owner),
      },
      logger: this.#logger(metadata),
      metadata,
    };
  }

  #view(point: string): ContributionView<unknown> {
    const view = this.#environment.contributions.view(point);
    return {
      ...view,
      subscribe: (listener) =>
        register([this.lifetime], () =>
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
    return register([this.lifetime, listener.owner], () => {
      this.listeners.set(event, listeners);
      listeners.add(listener);
      return () => {
        if (listeners.delete(listener) && !listeners.size) this.listeners.delete(event);
      };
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

export function adopt<Result>(result: Result): Borrowed<Result> {
  const then = (result as Partial<PromiseLike<unknown>> | null | undefined)?.then;
  return (typeof then === 'function' ? Promise.resolve(result) : result) as Borrowed<Result>;
}
