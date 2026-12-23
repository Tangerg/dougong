import { computed, signal, type Readable } from '@dougongjs/reactive';
import type { Edit } from '../composition/edits.js';
import { Graph } from '../composition/graph.js';
import {
  compilePhase,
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
import type { Host, HostOptions, HostSnapshot } from './host.js';
import { adopt, Instance, type InstanceEnvironment, type Instances } from './instance.js';

// Everything that is true of the Host. Each transition replaces it as a whole.
interface State extends Composition {
  // The committed ones. Only a running Host has any.
  readonly instances: Instances;
  // What went wrong in the last command.
  readonly failures: readonly Failure[];
  // The one in progress.
  readonly command: Command | undefined;
}

interface Command {
  readonly status: 'starting' | 'changing' | 'stopping';
  readonly affected: ReadonlySet<string>;
  // The committed Instances that are not affected. They run on, and others can use them meanwhile.
  readonly unaffected: Instances;
}

// Whether an Instance is gone, or a Promise of it while it is stopping.
type Released = boolean | Promise<boolean>;

// The only place that commits. What others can see follows from the committed state and the command
// in progress, so nothing is announced or withdrawn separately.
class Engine implements Host {
  readonly diagnostics: Readable<HostSnapshot>;
  readonly #environment: InstanceEnvironment;
  // Every decision goes by the last transition. A calculation gets the one that everyone sees.
  readonly #state: () => State;
  readonly #setState: (state: State) => void;
  readonly #contributions = new Map<string, Contributions>();
  readonly #targets = new WeakMap<Plan, Target>();
  // Starting, committed and stopping Instances, from the oldest to the newest. One leaves when it has
  // released everything.
  readonly #owned = new Set<Instance>();
  #generation = 0;
  // Ends when a quarantined Host has stopped everything it can.
  #aftermath: Promise<void> | undefined;

  constructor({ name = 'host', log, onError }: HostOptions) {
    [, this.#setState, this.#state] = signal<State>({
      phase: 'stopped',
      revision: 0,
      declarations: new Map(),
      graph: new Graph(new Map()),
      instances: new Map(),
      failures: Object.freeze([]),
      command: undefined,
    });
    this.diagnostics = computed(() => describe(name, this.#state()));
    this.#environment = {
      hostName: name,
      log,
      report: (installation, error) => {
        if (onError) onError({ installation, error });
        else void Promise.reject(error);
      },
      available: () => availableIn(this.#state()),
      contributions: (point) => this.#contributionsTo(point),
      isCommitted: (instance) => this.#state().instances.get(instance.id) === instance,
    };
  }

  readonly plan = async (edits: readonly Edit[], signal?: AbortSignal): Promise<Plan> => {
    const state = this.#healthy();
    const compile = () => compileTarget(state, edits);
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
    if (target.affected.size) await this.#run('changing', target, signal);
  };

  readonly start = async (signal?: AbortSignal) => {
    const state = this.#idle();
    if (state.phase === 'running') return;
    await this.#run('starting', compilePhase(state, 'running'), signal);
  };

  readonly stop = async () => {
    if (this.#aftermath) return this.#aftermath;
    const state = this.#idle();
    if (state.phase === 'stopped') return;
    await this.#run('stopping', compilePhase(state, 'stopped'));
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

  readonly contributions = <T>({ id }: ExtensionPoint<T>) =>
    this.#contributionsTo(id).view as ContributionView<T>;

  readonly inspect = () => Array.from(this.#owned, (instance) => instance.snapshot());

  // Stops the affected Installations, and starts them again as the target declares.
  async #run(status: Command['status'], target: Target, signal?: AbortSignal): Promise<void> {
    const { affected } = target;
    const previous = this.#state();
    const stopping = [...affected].flatMap((id) => previous.instances.get(id) ?? []);
    const busy = stopping.find((instance) => instance.busy);
    if (busy)
      throw new DougongError('HOST_BUSY', `'${busy.id}' is in use`, {
        details: { installations: [busy.id] },
      });
    signal?.throwIfAborted();
    const unaffected = new Map([...previous.instances].filter(([id]) => !affected.has(id)));
    this.#setState({ ...previous, command: { status, affected, unaffected } });

    const failures = await this.#release(stopping);
    if (!failures.length && (await this.#reach(target, failures, signal))) return;
    // Only the caller can end a command without a failure.
    const cancelled = !failures.length;
    // Something that still holds on would collide with a second Instance of its Installation.
    const stuck = [...this.#owned].some(({ id }) => affected.has(id));
    // Runs the previous declarations again.
    if (stuck || !(await this.#reach({ ...previous, affected }, failures)))
      throw this.#quarantine(failures);
    if (cancelled) throw signal!.reason;
    throw commandFailed('TRANSITION_FAILED', 'The Host is back in its previous state', failures);
  }

  // Starts the affected Installations, each as soon as its own providers are ready, and puts the
  // target in place. If a setup fails or the caller cancels before that, everything started here
  // stops again and the Host stays where it is.
  async #reach(target: Target, failures: Failure[], signal?: AbortSignal): Promise<boolean> {
    const { phase, revision, declarations, graph, affected } = target;
    const unaffected = availableIn(this.#state());
    const started = new Map<string, Instance>();
    const instanceOf = (id: string) => (started.get(id) ?? unaffected.get(id))!;
    const ready = new Map<string, Promise<void>>();
    let undoing: Promise<Failure[]> | undefined;
    // Also tells the setups that are still running to end.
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
      this.#owned.add(instance);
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
      for (const id of graph.order) if (affected.has(id)) ready.set(id, start(id));
    }
    await Promise.all(ready.values());
    signal?.removeEventListener('abort', undo);
    if (undoing) {
      failures.push(...(await undoing));
      return false;
    }
    const running = phase === 'running' ? [...declarations.keys()] : [];
    const instances = new Map(running.map((id) => [id, instanceOf(id)]));
    this.#finish({ phase, revision, declarations, graph, instances, failures });
    return true;
  }

  // Nothing stays available without a healthy state to return to. What still runs stops as well. The
  // command does not wait for that, because its caller may be using it.
  #quarantine(failures: readonly Failure[]) {
    // Comes first, because whoever sees the new state can already wait for this.
    this.#aftermath = this.#release(availableIn(this.#state()).values()).then((late) => {
      for (const { installation, error } of late) this.#environment.report(installation, error);
    });
    this.#finish({ ...this.#state(), phase: 'quarantined', instances: new Map(), failures });
    return this.#quarantineError();
  }

  #finish(state: Omit<State, 'command'>) {
    // The diagnostics share them with whoever receives the error of the command.
    Object.freeze(state.failures);
    this.#setState({ ...state, command: undefined });
  }

  // Stops the given Instances, consumers first. One stays owned if it could not release everything, or
  // if a consumer that is still there may use it.
  async #release(instances: Iterable<Instance>): Promise<Failure[]> {
    const failures: Failure[] = [];
    const release = async (instance: Instance, consumers: Iterable<Released>) => {
      if ((await Promise.all(consumers)).includes(false)) return false;
      try {
        await instance.lifetime.dispose();
      } catch (error) {
        failures.push(Object.freeze({ installation: instance.id, error }));
        return false;
      }
      this.#owned.delete(instance);
      return true;
    };
    const consumersOf = new Map(
      Array.from(instances, (instance): [Instance, Released[]] => [instance, []]),
    );
    const releases: Released[] = [];
    // An Instance is always newer than its providers, so the newest comes first.
    for (const instance of [...this.#owned].reverse()) {
      const consumers = consumersOf.get(instance);
      const released = consumers ? release(instance, consumers) : false;
      if (consumers) releases.push(released);
      for (const provider of instance.providers.values()) consumersOf.get(provider)?.push(released);
    }
    await Promise.all(releases);
    return failures;
  }

  #contributionsTo(point: string) {
    const known = this.#contributions.get(point);
    if (known) return known;
    const contributions = new Contributions(point, this.#environment.available);
    this.#contributions.set(point, contributions);
    return contributions;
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

// Others can use a committed Instance until a command begins to stop it.
function availableIn({ instances, command }: State): Instances {
  return command?.unaffected ?? instances;
}

function describe(name: string, state: State): HostSnapshot {
  const { phase, revision, declarations, graph, instances, failures, command } = state;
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
    failures,
  });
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
