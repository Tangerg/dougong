import { computed, signal, type Readable } from '@dougongjs/reactive';
import type { Edit } from '../composition/edits.js';
import { Graph } from '../composition/graph.js';
import {
  compileEdits,
  compilePhase,
  describeTarget,
  type Composition,
  type Plan,
  type Target,
} from '../composition/plan.js';
import type { ExtensionPoint, Requirement } from '../contracts.js';
import { combineErrors, DougongError, type Failure } from '../errors.js';
import { adopt } from '../lifetime/callback.js';
import { isCancellationReason, waitForResult } from '../lifetime/cancellation.js';
import type { ContributionView } from '../plugin/context.js';
import { Contributions } from './contributions.js';
import type { Host, HostOptions, HostSnapshot } from './host.js';
import { Instance, type InstanceEnvironment, type Instances } from './instance.js';

interface State extends Composition {
  readonly committed: Instances;
  readonly failures: readonly Failure[];
  readonly command: Command | undefined;
}

interface Command {
  readonly status: 'starting' | 'changing' | 'stopping';
  readonly affected: ReadonlySet<string>;
  readonly available: Instances;
}

class Engine implements Host {
  readonly diagnostics: Readable<HostSnapshot>;
  readonly #environment: InstanceEnvironment;
  readonly #state: () => State;
  readonly #setState: (state: State) => void;
  readonly #targets = new WeakMap<Plan, Target>();
  readonly #views = new WeakMap<object, ContributionView<unknown>>();
  readonly #unreleased = new Set<Instance>();
  #generation = 0;
  #quarantineStop: Promise<void> | undefined;

  constructor(options: HostOptions) {
    const { name = 'host', log, onError } = options;
    [, this.#setState, this.#state] = signal<State>({
      phase: 'stopped',
      revision: 0,
      declarations: new Map(),
      graph: new Graph(new Map()),
      committed: new Map(),
      failures: Object.freeze([]),
      command: undefined,
    });
    this.diagnostics = computed(() => describe(name, this.#state()));
    const available = () => availableIn(this.#state());
    this.#environment = {
      hostName: name,
      log: log?.bind(options),
      report: (installation, error) => {
        if (onError) onError.call(options, { installation, error });
        else void Promise.reject(error);
      },
      available,
      contributions: new Contributions(available),
      isCommitted: (instance) => this.#state().committed.get(instance.id) === instance,
    };
  }

  readonly plan = async (edits: readonly Edit[], signal?: AbortSignal): Promise<Plan> => {
    const state = this.#healthy();
    const compile = () => compileEdits(state, edits);
    const target = await (signal ? waitForResult(signal, compile) : compile());
    this.#requireNext(target);
    const plan = describeTarget(state, target);
    this.#targets.set(plan, target);
    return plan;
  };

  readonly apply = async (plan: Plan, signal?: AbortSignal) => {
    this.#idle();
    const target = this.#targets.get(plan);
    if (!target) throw stalePlan('The plan belongs to another Host');
    this.#requireNext(target);
    if (target.affected.size) await this.#transition('changing', target, signal);
  };

  readonly start = async (signal?: AbortSignal) => {
    const state = this.#idle();
    if (state.phase === 'running') return;
    await this.#transition('starting', compilePhase(state, 'running'), signal);
  };

  readonly stop = async () => {
    if (this.#quarantineStop) return this.#quarantineStop;
    const state = this.#idle();
    if (state.phase === 'stopped') return;
    await this.#transition('stopping', compilePhase(state, 'stopped'));
  };

  readonly use = <Result>({ kind, id }: Requirement, callback: (value: never) => Result) => {
    const state = this.#state();
    const provider = state.graph.providerOf(id);
    if (kind === 'optional' && provider === undefined && state.phase === 'running')
      return adopt(callback(undefined as never));
    const instance = provider === undefined ? undefined : availableIn(state).get(provider);
    if (!instance)
      throw new DougongError('SERVICE_UNAVAILABLE', `Service '${id}' is not available`, {
        details: { contract: id },
      });
    return instance.borrow(instance.lifetime, () => callback(instance.services.get(id) as never));
  };

  readonly contributions = <T>(point: ExtensionPoint<T>) => {
    const view = this.#views.get(point) ?? this.#environment.contributions.view(point.id);
    this.#views.set(point, view);
    return view as ContributionView<T>;
  };

  readonly inspect = () => Array.from(this.#unreleased, (instance) => instance.snapshot());

  async #transition(status: Command['status'], target: Target, signal?: AbortSignal) {
    const { affected } = target;
    const previous = this.#state();
    const stopping = [...previous.committed.values()].filter(({ id }) => affected.has(id));
    const borrowed = stopping.find((instance) => instance.isBorrowed);
    if (borrowed)
      throw new DougongError('HOST_BUSY', `'${borrowed.id}' is in use`, {
        details: { installations: [borrowed.id] },
      });
    signal?.throwIfAborted();
    const available = new Map([...previous.committed].filter(([id]) => !affected.has(id)));
    this.#setState({ ...previous, command: { status, affected, available } });

    const failures = await this.#release(stopping);
    if (!failures.length && (await this.#tryCommit(target, failures, signal))) return;
    const cancelled = !failures.length;
    const stuck = [...this.#unreleased].some(({ id }) => affected.has(id));
    const restored = !stuck && (await this.#tryCommit({ ...previous, affected }, failures));
    if (!restored) throw this.#quarantine(failures);
    if (cancelled) throw signal!.reason;
    throw commandFailed('TRANSITION_FAILED', 'The Host is back in its previous state', failures);
  }

  async #tryCommit(target: Target, failures: Failure[], signal?: AbortSignal): Promise<boolean> {
    const { phase, revision, declarations, graph, affected } = target;
    const unaffected = availableIn(this.#state());
    const started = new Map<string, Instance>();
    const instanceOf = (id: string) => (started.get(id) ?? unaffected.get(id))!;
    const ready = new Map<string, Promise<void>>();
    let undoing: Promise<Failure[]> | undefined;
    const undo = () => {
      undoing ??= this.#release(started.values());
    };
    const start = async (id: string) => {
      const provided = graph.providedTo(id);
      await Promise.all(provided.map(({ provider }) => ready.get(provider)));
      if (undoing) return;
      const instance = new Instance(
        id,
        this.#generation,
        declarations.get(id)!,
        new Map(provided.map(({ contract, provider }) => [contract, instanceOf(provider)])),
        this.#environment,
      );
      this.#unreleased.add(instance);
      started.set(id, instance);
      try {
        await instance.setup();
      } catch (error) {
        if (!isCancellationReason(instance.lifetime.signal, error))
          failures.push(Object.freeze({ installation: id, error }));
        undo();
      }
    };

    signal?.addEventListener('abort', undo);
    if (signal?.aborted) undo();
    if (phase === 'running') {
      this.#generation++;
      for (const id of graph.startOrder) if (affected.has(id)) ready.set(id, start(id));
    }
    await Promise.all(ready.values());
    signal?.removeEventListener('abort', undo);
    if (undoing) {
      failures.push(...(await undoing));
      return false;
    }
    const running = phase === 'running' ? [...declarations.keys()] : [];
    const committed = new Map(running.map((id) => [id, instanceOf(id)]));
    this.#finish({ phase, revision, declarations, graph, committed, failures });
    return true;
  }

  #quarantine(failures: readonly Failure[]) {
    const running = [...availableIn(this.#state()).values()];
    this.#quarantineStop = Promise.resolve()
      .then(() => this.#release(running))
      .then((late) => {
        for (const { installation, error } of late) this.#environment.report(installation, error);
      });
    this.#finish({ ...this.#state(), phase: 'quarantined', committed: new Map(), failures });
    return this.#quarantineError();
  }

  #finish(state: Omit<State, 'command'>) {
    Object.freeze(state.failures);
    this.#setState({ ...state, command: undefined });
  }

  async #release(instances: Iterable<Instance>): Promise<Failure[]> {
    const failures: Failure[] = [];
    const consumersOf = new Map(
      Array.from(instances, (instance): [Instance, Set<Instance>] => [instance, new Set()]),
    );
    for (const consumer of this.#unreleased)
      for (const provider of consumer.providers.values()) consumersOf.get(provider)?.add(consumer);

    const release = async (instance: Instance): Promise<void> => {
      try {
        await instance.lifetime.dispose();
      } catch (error) {
        failures.push(Object.freeze({ installation: instance.id, error }));
        return;
      }
      this.#unreleased.delete(instance);
      const unused = [...instance.providers.values()].filter((provider) => {
        const consumers = consumersOf.get(provider);
        return consumers?.delete(instance) && !consumers.size;
      });
      await Promise.all(unused.map(release));
    };
    const unused = [...consumersOf.keys()].filter((instance) => !consumersOf.get(instance)!.size);
    await Promise.all(unused.reverse().map(release));
    return failures;
  }

  #healthy(): State {
    const state = this.#state();
    if (state.phase === 'quarantined') throw this.#quarantineError();
    return state;
  }

  #idle(): State {
    const state = this.#healthy();
    if (state.command) throw new DougongError('HOST_BUSY', 'The Host is running another command');
    return state;
  }

  #requireNext({ revision }: Target) {
    if (revision !== this.#state().revision + 1)
      throw stalePlan('The Host has changed since the plan was made');
  }

  #quarantineError() {
    return commandFailed(
      'HOST_QUARANTINED',
      'The Host could not return to a healthy state and accepts no more commands',
      this.#state().failures,
    );
  }
}

export function createHost(options: HostOptions = {}): Host {
  return new Engine(options);
}

function availableIn({ committed, command }: State): Instances {
  return command?.available ?? committed;
}

function describe(name: string, state: State): HostSnapshot {
  const { phase, revision, declarations, graph, committed, failures, command } = state;
  const installations = Array.from(declarations, ([id, { plugin, origin }]) =>
    Object.freeze({
      id,
      pluginName: plugin.name,
      origin,
      status: command?.affected.has(id) ? ('changing' as const) : phase,
      generation: committed.get(id)?.generation,
    }),
  );
  return Object.freeze({
    name,
    status: command?.status ?? phase,
    revision,
    installations: Object.freeze(installations),
    bindings: graph.bindings,
    failures,
  });
}

function stalePlan(message: string) {
  return new DougongError('PLAN_STALE', message);
}

function commandFailed(code: string, message: string, failures: readonly Failure[]) {
  const installations = [...new Set(failures.map(({ installation }) => installation))];
  const errors = failures.map(({ error }) => error);
  return new DougongError(code, `${message}. Failed: ${installations.join(', ')}`, {
    cause: combineErrors(errors, message),
    details: { failures, installations },
  });
}
