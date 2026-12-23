import { expect, it } from 'vitest';
import { extensionPoint, optional, service } from 'dougong/contracts';
import { capturePluginDeclaration } from '../src/advanced';
import { createCancellation, createHost, type Plan, type PluginContext } from '../src/index';

// Random changes drive a real Host. An independent model knows only what is declared and derives
// who provides what, which generations restart and who must outlive whom. Every step compares both.
const runs = 24;
const stepsPerRun = 60;
const ids = Array.from({ length: 10 }, (_, index) => `installation-${index}`);
const contracts = Array.from({ length: 6 }, (_, index) => `random/service-${index}`);
const generationsPoint = extensionPoint<Generation>('random/generations');

interface Declaration {
  readonly id: string;
  readonly origin: { readonly step: number };
  readonly configuration: number;
  readonly provides: readonly string[];
  readonly requires: ReadonlyArray<{ readonly contract: string; readonly optional: boolean }>;
  readonly fails: 'setup' | 'cleanup' | undefined;
}
type Declarations = ReadonlyMap<string, Declaration>;

// One execution of an Installation. Its consumers receive this object as every Service it provides.
interface Generation {
  readonly id: string;
  readonly number: number;
  readonly configuration: number;
  readonly providers: Readonly<Record<string, Generation | undefined>>;
  phase: 'preparing' | 'ready' | 'released' | 'failed';
}

type Random = (limit: number) => number;

function randomSource(seed: number): Random {
  let state = seed;
  return (limit) => (state = (state * 48_271) % 2_147_483_647) % limit;
}

function providerOf(declarations: Declarations, contract: string) {
  return [...declarations.values()].find(({ provides }) => provides.includes(contract))?.id;
}

function rejectionOf(declarations: Declarations) {
  const all = [...declarations.values()];
  const provided = all.flatMap(({ provides }) => provides);
  if (new Set(provided).size < provided.length) return 'SERVICE_CONFLICT';
  const required = all.flatMap(({ requires }) => requires.filter((item) => !item.optional));
  if (required.some(({ contract }) => !provided.includes(contract))) return 'SERVICE_MISSING';
  // Repeatedly drop whatever no longer waits for a provider. Only a cycle can be left over.
  const waiting = new Set(declarations.keys());
  for (let size = -1; size !== waiting.size;) {
    size = waiting.size;
    for (const { id, requires } of all)
      if (!requires.some(({ contract }) => waiting.has(providerOf(declarations, contract)!)))
        waiting.delete(id);
  }
  return waiting.size ? 'SERVICE_CYCLE' : undefined;
}

function affectedBy(changed: Iterable<string>, versions: readonly Declarations[]) {
  const affected = new Set(changed);
  for (const id of affected)
    for (const declarations of versions)
      for (const consumer of declarations.values())
        if (consumer.requires.some(({ contract }) => providerOf(declarations, contract) === id))
          affected.add(consumer.id);
  return affected;
}

function randomDeclaration(id: string, step: number, declared: Declarations, random: Random) {
  // Many replacements keep one side of their contracts or differ only in what is optional.
  const previous = declared.get(id);
  const provides =
    (random(2) ? undefined : previous?.provides)
    ?? contracts.filter((contract) => {
      const current = providerOf(declared, contract);
      return !random(current === undefined || current === id ? 5 : 60);
    });
  const required =
    (random(2) ? undefined : previous?.requires.map(({ contract }) => contract))
    ?? contracts.filter(() => !random(3));
  const requires = required
    .filter((contract) => !provides.includes(contract))
    .map((contract) => ({
      contract,
      optional: providerOf(declared, contract) === undefined ? random(24) > 0 : !random(3),
    }));
  const fault = random(60);
  const fails = fault < 5 ? 'setup' : fault < 7 ? 'cleanup' : undefined;
  return { id, origin: { step }, configuration: step, provides, requires, fails } as const;
}

async function compareRandomChanges(seed: number, count: (outcome: string) => void) {
  const random = randomSource(seed);
  const host = createHost();
  const generations: Generation[] = [];
  const violations: string[] = [];
  let thrown: Error[] = [];
  let declared: Declarations = new Map();
  let running = false;
  let observer: Disposable | undefined;
  let step = 0;

  const pause = async () => {
    for (let turns = random(6); turns; turns--) await Promise.resolve();
  };
  const inPhase = (phase: Generation['phase']) =>
    generations.filter((item) => item.phase === phase);
  const ready = () => new Map(inPhase('ready').map((item) => [item.id, item]));
  const fail = (message: string) => {
    const failure = new Error(message);
    thrown.push(failure);
    throw failure;
  };
  const instanceRow = ({ id, number }: Generation) =>
    expect.objectContaining({ installation: id, generation: number });
  const requireProviders = ({ id, providers }: Generation, moment: string) => {
    for (const provider of Object.values(providers))
      if (provider && provider.phase !== 'ready')
        violations.push(`${id} found ${provider.id} ${provider.phase} ${moment}`);
  };

  const pluginOf = ({ id, provides, requires, fails }: Declaration) =>
    capturePluginDeclaration({
      name: id,
      requires: Object.fromEntries(
        requires.map((item) => {
          const token = service<Generation>(item.contract);
          return [item.contract, item.optional ? optional(token) : token];
        }),
      ),
      provides: Object.fromEntries(provides.map((contract) => [contract, service(contract)])),
      async setup(context: PluginContext, configuration: number) {
        const { lifetime, contributions, metadata } = context;
        const providers = context.dependencies as Generation['providers'];
        const generation: Generation = {
          ...{ id, configuration, providers },
          number: metadata.generation,
          phase: 'preparing',
        };
        generations.push(generation);
        requireProviders(generation, 'when its setup began');
        lifetime.defer(async () => {
          requireProviders(generation, 'when its cleanup began');
          await pause();
          requireProviders(generation, 'before its cleanup finished');
          generation.phase = fails === 'cleanup' ? 'failed' : 'released';
          if (fails === 'cleanup') fail(`${id} cannot release its resource`);
        });
        contributions.add(generationsPoint, 'generation', generation);
        await pause();
        if (fails === 'setup') fail(`${id} cannot start`);
        generation.phase = 'ready';
        return provides.length
          ? Object.fromEntries(provides.map((contract) => [contract, generation]))
          : undefined;
      },
    });

  // Skipped reads let several changes accumulate behind one snapshot.
  function toggleObserver() {
    if (random(4)) return;
    observer?.[Symbol.dispose]();
    observer = observer
      ? undefined
      : host.diagnostics.subscribe(() => {
          if (random(2)) return;
          const { status, stateRevision } = host.diagnostics.get();
          if (status !== host.status || stateRevision !== host.stateRevision)
            violations.push(`${status} at ${stateRevision} was read while ${host.status}`);
        });
  }

  async function toggleExecution() {
    const error = await (running ? host.stop() : host.start()).catch((reason: unknown) => reason);
    if (inPhase('failed').length) return error;
    const broken = [...declared.values()].some(({ fails }) => fails === 'setup');
    if (!running && broken) expect(error).toMatchObject({ details: { outcome: 'restored' } });
    else running = !running;
    return error;
  }

  async function change() {
    const draft = host.change();
    const next = new Map(declared);
    const targets = new Set(Array.from({ length: 1 + random(3) }, () => ids[random(ids.length)]!));
    for (const id of targets) {
      const current = next.get(id);
      const installation = current && host.installation(id)!;
      const intent = random(6);
      if (installation && intent === 0) {
        draft.configure(installation, step);
        next.set(id, { ...current, configuration: step });
      } else if (installation && intent === 1) {
        draft.remove(installation);
        next.delete(id);
      } else {
        const declaration = randomDeclaration(id, step, next, random);
        const { configuration, origin } = declaration;
        const source = { plugin: pluginOf(declaration), configuration, origin };
        if (installation) draft.replace(installation, source);
        else draft.install(id, source);
        next.set(id, declaration);
      }
    }
    const rejection = rejectionOf(next);
    const plan = await host.plan(draft).catch((reason: unknown) => reason);
    if (rejection) {
      count(rejection);
      expect(plan).toMatchObject({ code: rejection });
      return undefined;
    }

    const before = ready();
    const cancellation = random(8) ? undefined : createCancellation();
    const applying = host
      .apply(plan as Plan, cancellation?.signal)
      .catch((reason: unknown) => reason);
    if (cancellation) {
      await pause();
      await pause();
      cancellation.abort();
    }
    const result = await applying;
    if (inPhase('failed').length) return result;
    const committed = !Error.isError(result);
    const affected = affectedBy(targets, [declared, next]);
    const broken = [...affected].some((id) => next.get(id)?.fails === 'setup');
    count(committed ? 'committed' : cancellation ? 'cancelled' : 'restored');
    if (!cancellation) expect(committed).toBe(!running || !broken);
    if (committed) declared = next;
    const after = ready();
    for (const [id, generation] of before) {
      if (!affected.has(id)) expect(after.get(id)).toBe(generation);
      else if (committed) expect(after.get(id)).not.toBe(generation);
    }
    return result;
  }

  function requireProvidersFirst(ordered: readonly string[]) {
    for (const [index, id] of ordered.entries())
      for (const { contract } of declared.get(id)!.requires)
        expect(ordered.slice(index)).not.toContain(providerOf(declared, contract));
  }

  function verify() {
    const live = ready();
    expect([...live.keys()].toSorted()).toEqual(running ? [...declared.keys()].toSorted() : []);
    for (const [id, { configuration, providers }] of live) {
      const declaration = declared.get(id)!;
      expect(configuration).toBe(declaration.configuration);
      for (const { contract } of declaration.requires)
        expect(providers[contract]).toBe(live.get(providerOf(declared, contract)!));
    }
    const published = host.contributions(generationsPoint).get();
    const publishers = published.map(({ installation }) => installation);
    expect(publishers.toSorted()).toEqual([...live.keys()].toSorted());
    requireProvidersFirst(publishers);

    if (!random(3)) return;
    const status = running ? 'running' : 'stopped';
    const snapshot = host.diagnostics.get();
    expect(snapshot.status).toBe(status);
    expect(snapshot.installations).toEqual(
      Array.from(declared.values(), ({ id, origin, provides }) =>
        expect.objectContaining({
          ...{ id, status, origin, generation: live.get(id)?.number },
          plugin: expect.objectContaining({
            provides: provides.map((contract) => ({ alias: contract, id: contract })),
          }),
        }),
      ),
    );
    expect(host.instances.get()).toEqual(inPhase('ready').map(instanceRow));
    const bindings = Map.groupBy(snapshot.bindings, ({ installation }) => installation);
    requireProvidersFirst([...bindings.keys()]);
    for (const { id, requires } of declared.values())
      expect(bindings.get(id) ?? []).toEqual(
        requires.map((item) => ({
          installation: id,
          ...item,
          provider: providerOf(declared, item.contract),
        })),
      );
  }

  // Whatever a plugin threw during a command reaches the caller of that command, once.
  function verifyFailures(outcome: unknown) {
    if (!thrown.length) return;
    const cause = Error.isError(outcome) && outcome.cause;
    const received = cause instanceof AggregateError ? cause.errors : [cause];
    expect(received).toHaveLength(thrown.length);
    expect(new Set(received)).toEqual(new Set(thrown));
  }

  // A failed consumer keeps its providers. Every other generation has been released.
  function verifyQuarantine(error: unknown) {
    count('quarantined');
    expect(error).toMatchObject({ code: 'HOST_QUARANTINED' });
    const recorded = host.diagnostics.get().error?.errors?.map(({ message }) => message);
    expect(recorded?.toSorted()).toEqual(thrown.map(({ message }) => message).toSorted());
    const retained = new Set(inPhase('failed'));
    for (const { providers } of retained)
      for (const provider of Object.values(providers)) if (provider) retained.add(provider);
    expect(generations.filter((item) => item.phase !== 'released')).toEqual(
      expect.arrayContaining([...retained]),
    );
    expect(inPhase('released')).toHaveLength(generations.length - retained.size);
    expect(host.instances.get()).toEqual(
      generations.filter((item) => retained.has(item)).map(instanceRow),
    );
  }

  try {
    while (step++ < stepsPerRun) {
      toggleObserver();
      // The last step leaves the Host stopped, so every generation must be gone.
      const changes = step === stepsPerRun ? !running : random(running ? 16 : 2);
      thrown = [];
      const outcome = await (changes ? change() : toggleExecution());
      expect(violations).toEqual([]);
      verifyFailures(outcome);
      if (inPhase('failed').length) return verifyQuarantine(outcome);
      verify();
    }
    expect(inPhase('released')).toHaveLength(generations.length);
  } catch (cause) {
    throw new Error(`Seed ${seed} diverged at step ${step}`, { cause });
  }
}

// The default time limit suits a single scenario, not over a thousand changes on a busy machine.
it(
  'keeps the Host equal to an independent model across random changes',
  { timeout: 30_000 },
  async () => {
    const outcomes = new Set<string>();
    for (let seed = 1; seed <= runs; seed++)
      await compareRandomChanges(seed, (outcome) => outcomes.add(outcome));
    // The generator must keep reaching every way a change can end.
    expect([...outcomes].toSorted()).toEqual([
      'SERVICE_CONFLICT',
      'SERVICE_CYCLE',
      'SERVICE_MISSING',
      'cancelled',
      'committed',
      'quarantined',
      'restored',
    ]);
  },
);
