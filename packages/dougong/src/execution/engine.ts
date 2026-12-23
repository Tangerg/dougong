import { batch, computed, signal, type Readable } from '@dougongjs/reactive';
import type { Edit } from '../composition/edits.js';
import { Graph } from '../composition/graph.js';
import {
  compileTarget,
  describeTarget,
  type Composition,
  type Plan,
  type Target,
} from '../composition/plan.js';
import type { ExtensionPoint, Requirement } from '../contracts.js';
import { DougongError, type Failure } from '../errors.js';
import { isCancellationReason, waitForResult } from '../lifetime/cancellation.js';
import type { ContributionView } from '../plugin/context.js';
import { Contributions } from './contributions.js';
import { Events } from './events.js';
import type { Host, HostOptions, HostSnapshot } from './host.js';
import { Instance, type InstanceEnvironment, type Roster } from './instance.js';

type Instances = ReadonlyMap<string, Instance>;

interface State extends Composition {
  readonly phase: 'stopped' | 'running' | 'quarantined';
  readonly revision: number;
  // The committed Instances in declaration order. Only a running Host has any.
  readonly instances: Instances;
}

interface Command {
  readonly status: 'starting' | 'changing' | 'stopping';
  readonly affected: ReadonlySet<string>;
}

// The only place that commits. What others can see follows from the committed state and the command
// in progress, so nothing is announced or withdrawn separately.
class Engine implements Host, Roster {
  readonly diagnostics: Readable<HostSnapshot>;
  readonly #environment: InstanceEnvironment;
  readonly #state: Readable<State>;
  readonly #setState: (state: State) => void;
  readonly #command: Readable<Command | undefined>;
  readonly #setCommand: (command: Command | undefined) => void;
  readonly #failures: Readable<readonly Failure[]>;
  readonly #setFailures: (failures: readonly Failure[]) => void;
  readonly #contributions = new Map<string, Contributions>();
  readonly #targets = new WeakMap<Plan, Target>();
  // Starting, committed and stopping Instances. One leaves when it has released everything.
  readonly #owned = new Set<Instance>();
  #generation = 0;
  // Ends when a quarantined Host has stopped everything it can.
  #aftermath: Promise<void> | undefined;

  constructor({ name = 'host', log, onError }: HostOptions) {
    [this.#state, this.#setState] = signal<State>({
      phase: 'stopped',
      revision: 0,
      declarations: new Map(),
      graph: new Graph(new Map()),
      instances: new Map(),
    });
    [this.#command, this.#setCommand] = signal<Command | undefined>(undefined);
    [this.#failures, this.#setFailures] = signal<readonly Failure[]>([]);
    this.diagnostics = computed(() => this.#describe(name));
    this.#environment = {
      hostName: name,
      log,
      report: (installation, error) => {
        if (onError) onError({ installation, error });
        else void Promise.reject(error);
      },
      events: new Events(this),
      contributions: (point) => this.#contributionsTo(point),
      isCommitted: (instance) => this.#state.get().instances.get(instance.id) === instance,
    };
  }

  readonly plan = async (edits: readonly Edit[], signal?: AbortSignal): Promise<Plan> => {
    const state = this.#healthy();
    const compile = () => compileTarget(state, edits, state.phase === 'running');
    const target = await (signal ? waitForResult(signal, compile) : compile());
    this.#requireRevision(state.revision);
    const plan = describeTarget(state.revision, state.declarations, target);
    this.#targets.set(plan, target);
    return plan;
  };

  readonly apply = async (plan: Plan, signal?: AbortSignal) => {
    this.#idle();
    const target = this.#targets.get(plan);
    if (!target) throw stalePlan('The plan belongs to another Host');
    this.#requireRevision(plan.revision);
    if (target.affected.size) await this.#run('changing', target, signal);
  };

  readonly start = async (signal?: AbortSignal) => {
    const { phase, declarations, graph } = this.#idle();
    if (phase === 'running') return;
    const affected = new Set(graph.order);
    await this.#run('starting', { declarations, graph, running: true, affected }, signal);
  };

  readonly stop = async () => {
    if (this.#aftermath) return this.#aftermath;
    const { phase, declarations, graph } = this.#idle();
    if (phase === 'stopped') return;
    const affected = new Set(graph.order);
    await this.#run('stopping', { declarations, graph, running: false, affected });
  };

  readonly use = <Result>({ kind, id }: Requirement, callback: (value: never) => Result) => {
    const { phase, graph, instances } = this.#state.get();
    const provider = graph.providerOf(id);
    if (kind === 'optional' && provider === undefined && phase === 'running')
      return callback(undefined as never);
    const instance = provider === undefined ? undefined : instances.get(provider);
    if (!instance || !this.isAvailable(instance))
      throw new DougongError('SERVICE_UNAVAILABLE', `Service '${id}' is not available`, {
        details: { contract: id },
      });
    return instance.borrow(instance.lifetime, () => callback(instance.services.get(id) as never));
  };

  readonly contributions = <T>({ id }: ExtensionPoint<T>) =>
    this.#contributionsTo(id).view as ContributionView<T>;

  readonly inspect = () => Array.from(this.#owned, (instance) => instance.snapshot());

  // Others can use a committed Instance until a command begins to stop it.
  isAvailable(instance: Instance) {
    return (
      this.#state.get().instances.get(instance.id) === instance
      && !this.#command.get()?.affected.has(instance.id)
    );
  }

  arrange<Item extends { readonly instance: Instance }>(items: Iterable<Item>) {
    const { graph } = this.#state.get();
    return [...items]
      .filter(({ instance }) => this.isAvailable(instance))
      .sort((a, b) => graph.positionOf(a.instance.id) - graph.positionOf(b.instance.id));
  }

  // Stops the affected Installations and starts them again as the target declares.
  async #run(status: Command['status'], target: Target, signal?: AbortSignal): Promise<void> {
    const { declarations, graph, running, affected } = target;
    const previous = this.#state.get();
    const stopping = [...affected].flatMap((id) => previous.instances.get(id) ?? []);
    const busy = stopping.find((instance) => instance.busy);
    if (busy)
      throw new DougongError('HOST_BUSY', `'${busy.id}' is in use`, {
        details: { installations: [busy.id] },
      });
    signal?.throwIfAborted();
    this.#setCommand({ status, affected });

    const failures = await this.#release(stopping);
    if (!failures.length) {
      const instances = running
        ? await this.#start(target, previous.instances, failures, signal)
        : new Map();
      if (instances) {
        const phase = running ? 'running' : 'stopped';
        const revision = previous.revision + 1;
        this.#finish({ phase, revision, declarations, graph, instances });
        return;
      }
    }
    // Only the caller can end a command without a failure.
    const cancelled = !failures.length;
    const restored = await this.#restore(previous, affected, failures);
    if (!restored) throw this.#quarantine(failures);
    this.#finish(restored, failures);
    if (cancelled) throw signal!.reason;
    throw commandFailed('TRANSITION_FAILED', 'The Host is back in its previous state', failures);
  }

  // Runs each setup as soon as its own providers are ready. If one fails or the caller cancels,
  // everything started here stops again and there is no result.
  async #start(
    { declarations, graph, affected }: Target,
    current: Instances,
    failures: Failure[],
    signal?: AbortSignal,
  ): Promise<Instances | undefined> {
    const generation = ++this.#generation;
    const started = new Map<string, Instance>();
    const ready = new Map<string, Promise<void>>();
    let cancelled = signal?.aborted;
    const cancel = () => {
      cancelled = true;
      // Tells the running setups to end. What cannot be released is collected below.
      for (const instance of started.values()) instance.release().catch(() => {});
    };
    const instanceOf = (id: string) => (affected.has(id) ? started.get(id) : current.get(id));
    const start = async (id: string) => {
      await Promise.all(Array.from(graph.providersOf(id), (provider) => ready.get(provider)));
      if (cancelled) return;
      const instance = new Instance(id, generation, this.#environment);
      this.#owned.add(instance);
      started.set(id, instance);
      try {
        await instance.setup(declarations.get(id)!, (contract) => {
          const provider = graph.providerOf(contract);
          return provider === undefined ? undefined : instanceOf(provider);
        });
      } catch (error) {
        if (!isCancellationReason(instance.lifetime.signal, error))
          failures.push({ installation: id, error });
        cancel();
      }
    };
    signal?.addEventListener('abort', cancel);
    for (const id of graph.order) if (affected.has(id)) ready.set(id, start(id));
    await Promise.all(ready.values());
    signal?.removeEventListener('abort', cancel);
    if (!cancelled) return new Map(Array.from(declarations.keys(), (id) => [id, instanceOf(id)!]));
    failures.push(...(await this.#release(started.values())));
    return undefined;
  }

  // Runs the previous declarations again, unless something that was stopped still holds on.
  async #restore(
    previous: State,
    affected: ReadonlySet<string>,
    failures: Failure[],
  ): Promise<State | undefined> {
    if ([...this.#owned].some(({ id }) => affected.has(id))) return undefined;
    if (previous.phase === 'stopped') return previous;
    const target = { ...previous, running: true, affected };
    const instances = await this.#start(target, previous.instances, failures);
    return instances && { ...previous, instances };
  }

  // Nothing stays available without a healthy state to return to. What still runs stops as well. The
  // command does not wait for that, because its caller may be using it.
  #quarantine(failures: readonly Failure[]) {
    const state = this.#state.get();
    const remaining = [...state.instances.values()].filter((instance) =>
      this.isAvailable(instance),
    );
    // Comes first, because whoever sees the new state can already wait for this.
    this.#aftermath = this.#stopAfterwards(remaining);
    this.#finish({ ...state, phase: 'quarantined', instances: new Map() }, failures);
    return this.#quarantineError();
  }

  async #stopAfterwards(instances: readonly Instance[]) {
    // Everyone sees the new state before anything stops.
    await undefined;
    for (const { installation, error } of await this.#release(instances))
      this.#environment.report(installation, error);
  }

  #finish(state: State, failures: readonly Failure[] = []) {
    batch(() => {
      this.#setState(state);
      this.#setFailures(failures);
      this.#setCommand(undefined);
    });
  }

  async #release(instances: Iterable<Instance>): Promise<Failure[]> {
    const failures: Failure[] = [];
    await Promise.all(
      Array.from(instances, async (instance) => {
        try {
          if (await instance.release()) this.#owned.delete(instance);
        } catch (error) {
          failures.push({ installation: instance.id, error });
        }
      }),
    );
    return failures;
  }

  #contributionsTo(point: string) {
    const contributions = this.#contributions.get(point) ?? new Contributions(point, this);
    this.#contributions.set(point, contributions);
    return contributions;
  }

  #healthy(): State {
    const state = this.#state.get();
    if (state.phase === 'quarantined') throw this.#quarantineError();
    return state;
  }

  #idle(): State {
    const state = this.#healthy();
    if (this.#command.get())
      throw new DougongError('HOST_BUSY', 'The Host is running another command');
    return state;
  }

  #requireRevision(revision: number) {
    if (this.#state.get().revision !== revision)
      throw stalePlan('The Host has changed since the plan was made');
  }

  #quarantineError() {
    return commandFailed(
      'HOST_QUARANTINED',
      'The Host could not return to a healthy state and accepts no more commands',
      this.#failures.get(),
    );
  }

  #describe(name: string): HostSnapshot {
    const { phase, revision, declarations, graph, instances } = this.#state.get();
    const command = this.#command.get();
    const installations = Array.from(declarations, ([id, { plugin, origin }]) =>
      Object.freeze({
        id,
        pluginName: plugin.name,
        origin,
        status: command?.affected.has(id) ? ('changing' as const) : phase,
        generation: instances.get(id)?.generation,
      }),
    );
    return Object.freeze({
      name,
      status: command?.status ?? phase,
      revision,
      installations: Object.freeze(installations),
      bindings: graph.bindings,
      failures: Object.freeze(this.#failures.get()),
    });
  }
}

export function createHost(options: HostOptions = {}): Host {
  return new Engine(options);
}

function stalePlan(message: string) {
  return new DougongError('PLAN_STALE', message);
}

// A single error stays the direct cause, where debuggers and error trackers look for it.
function commandFailed(code: string, message: string, failures: readonly Failure[]) {
  const installations = [...new Set(failures.map(({ installation }) => installation))];
  const errors = failures.map(({ error }) => error);
  return new DougongError(code, `${message}. Failed: ${installations.join(', ')}`, {
    cause: errors.length === 1 ? errors[0] : new AggregateError(errors, message),
    details: { failures, installations },
  });
}
