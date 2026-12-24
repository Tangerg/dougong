import { expect, it } from 'vitest';
import {
  configure,
  createHost,
  install,
  remove,
  replace,
  type AnyPlugin,
  type DougongError,
  type Edit,
  type Plan,
  type PlannedChange,
  type PluginContext,
} from 'dougong';
import { extensionPoint, optional, service } from 'dougong/contracts';

const runs = 24;
const stepsPerRun = 60;
const ids = Array.from({ length: 10 }, (_, index) => `installation-${index}`);
const contracts = Array.from({ length: 6 }, (_, index) => `random/service-${index}`);
const Generations = extensionPoint<Generation>('random/generations');

interface Declared {
  readonly id: string;
  readonly origin: number;
  readonly configuration: number;
  readonly provides: readonly string[];
  readonly requires: ReadonlyArray<{ readonly contract: string; readonly optional: boolean }>;
  readonly fails: 'setup' | 'cleanup' | undefined;
}
type Declarations = ReadonlyMap<string, Declared>;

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
  return hasCycle(declarations) ? 'SERVICE_CYCLE' : undefined;
}

function hasCycle(declarations: Declarations) {
  const waiting = new Set(declarations.keys());
  for (let pass = 0; pass < declarations.size; pass++)
    for (const { id, requires } of declarations.values())
      if (!requires.some(({ contract }) => waiting.has(providerOf(declarations, contract)!)))
        waiting.delete(id);
  return waiting.size > 0;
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

function expectedChange(
  installation: string,
  affected: ReadonlySet<string>,
  before: Declarations,
  after: Declarations,
): PlannedChange {
  const previous = before.get(installation);
  const declaration = after.get(installation);
  const origins = { previousOrigin: previous?.origin, origin: declaration?.origin };
  if (!previous) return { installation, kind: 'installed', ...origins };
  if (!declaration) return { installation, kind: 'removed', ...origins };
  if (declaration !== previous) return { installation, kind: 'updated', ...origins };
  const causes = declaration.requires
    .map(({ contract }) => ({
      contract,
      previousProvider: providerOf(before, contract),
      provider: providerOf(after, contract),
    }))
    .filter(
      ({ previousProvider, provider }) => previousProvider !== provider || affected.has(provider!),
    );
  return { installation, kind: 'restarted', ...origins, causes };
}

function randomDeclaration(id: string, step: number, declared: Declarations, random: Random) {
  const previous = declared.get(id);
  const sometimes = <T>(value: T) => (random(2) ? undefined : value);
  const provides =
    sometimes(previous?.provides)
    ?? contracts.filter((contract) => {
      const current = providerOf(declared, contract);
      return !random(current === undefined || current === id ? 5 : 60);
    });
  const required =
    sometimes(previous?.requires.map(({ contract }) => contract))
    ?? contracts.filter(() => !random(3));
  const requires = required
    .filter((contract) => !provides.includes(contract))
    .map((contract) => ({
      contract,
      optional: providerOf(declared, contract) === undefined ? random(24) > 0 : !random(3),
    }));
  const fault = random(60);
  const fails = fault < 5 ? 'setup' : fault < 7 ? 'cleanup' : undefined;
  return { id, origin: step, configuration: step, provides, requires, fails } as const;
}

async function compareRandomChanges(seed: number, count: (outcome: string) => void) {
  const random = randomSource(seed);
  const reported: unknown[] = [];
  const host = createHost({ onError: ({ error }) => void reported.push(error) });
  const published = host.contributions(Generations);
  const generations: Generation[] = [];
  const violations: string[] = [];
  let thrown: Error[] = [];
  let declared: Declarations = new Map();
  let running = false;
  let stopObserving: (() => void) | undefined;
  let step = 0;

  const pause = async (limit = 6) => {
    for (let turns = random(limit); turns; turns--) await undefined;
  };
  const inPhase = (phase: Generation['phase']) =>
    generations.filter((item) => item.phase === phase);
  const ready = () => new Map(inPhase('ready').map((item) => [item.id, item]));
  const fail = (message: string) => {
    const failure = new Error(message);
    thrown.push(failure);
    throw failure;
  };
  const requireProviders = ({ id, providers }: Generation, moment: string) => {
    for (const provider of Object.values(providers))
      if (provider && provider.phase !== 'ready')
        violations.push(`${id} found ${provider.id} ${provider.phase} ${moment}`);
  };

  const pluginOf = ({ id, provides, requires, fails }: Declared): AnyPlugin => ({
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
      const number = metadata.generation;
      const generation: Generation = { id, number, configuration, providers, phase: 'preparing' };
      generations.push(generation);
      requireProviders(generation, 'when its setup began');
      lifetime.defer(async () => {
        requireProviders(generation, 'when its cleanup began');
        await pause();
        requireProviders(generation, 'before its cleanup finished');
        generation.phase = fails === 'cleanup' ? 'failed' : 'released';
        if (fails === 'cleanup') fail(`${id} cannot release its resource`);
      });
      contributions.add(Generations, 'generation', generation);
      await pause();
      if (fails === 'setup') fail(`${id} cannot start`);
      generation.phase = 'ready';
      return Object.fromEntries(provides.map((contract) => [contract, generation]));
    },
  });

  function toggleObserver() {
    if (random(4)) return;
    stopObserving?.();
    stopObserving = stopObserving
      ? undefined
      : published.subscribe(() => {
          for (const { value } of published.get())
            if (value.phase !== 'ready') violations.push(`${value.id} was shown ${value.phase}`);
        });
  }

  async function toggleExecution() {
    const error = await (running ? host.stop() : host.start()).catch((reason: unknown) => reason);
    if (inPhase('failed').length) return error;
    const broken = [...declared.values()].some(({ fails }) => fails === 'setup');
    if (!running && broken) expect(error).toMatchObject({ code: 'TRANSITION_FAILED' });
    else running = !running;
    return error;
  }

  async function change() {
    const edits: Edit[] = [];
    const next = new Map(declared);
    const targets = new Set(Array.from({ length: 1 + random(3) }, () => ids[random(ids.length)]!));
    for (const id of targets) {
      const current = next.get(id);
      const intent = random(6);
      if (current && intent === 0) {
        edits.push(configure(id, step));
        next.set(id, { ...current, configuration: step });
      } else if (current && intent === 1) {
        edits.push(remove(id));
        next.delete(id);
      } else {
        const declaration = randomDeclaration(id, step, next, random);
        const { configuration, origin } = declaration;
        const edit = current ? replace : install;
        edits.push(edit(id, { plugin: pluginOf(declaration), configuration, origin }));
        next.set(id, declaration);
      }
    }
    const rejection = rejectionOf(next);
    const plan = await host.plan(edits).catch((reason: unknown) => reason);
    if (rejection) {
      count(rejection);
      expect(plan).toMatchObject({ code: rejection });
      return undefined;
    }
    const affected = running ? affectedBy(targets, [declared, next]) : targets;
    expect(new Set((plan as Plan).changes)).toEqual(
      new Set(Array.from(affected, (id) => expectedChange(id, affected, declared, next))),
    );

    const before = ready();
    const fewAbortsAreInTime = !running;
    const cancellation = random(fewAbortsAreInTime ? 2 : 8) ? undefined : new AbortController();
    const applying = host
      .apply(plan as Plan, cancellation?.signal)
      .catch((reason: unknown) => reason);
    let cancelled = false;
    if (cancellation) {
      await pause(12);
      cancelled = host.diagnostics.get().status === 'changing';
      cancellation.abort();
    }
    const result = await applying;
    if (inPhase('failed').length) return result;
    const committed = result === undefined;
    const broken = [...affected].some((id) => next.get(id)?.fails === 'setup');
    const kind = running ? 'cancelled' : 'cancelled while stopped';
    count(committed ? 'committed' : cancelled ? kind : 'restored');
    expect(committed).toBe(!cancelled && (!running || !broken));
    if (committed) declared = next;
    const after = ready();
    for (const [id, generation] of before) {
      if (!affected.has(id)) expect(after.get(id)).toBe(generation);
      else expect(after.get(id)).not.toBe(generation);
    }
    return result;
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
    const status = running ? 'running' : 'stopped';
    const expected = [...declared.values()];
    expect(published.get().map(({ value }) => value)).toEqual(
      running ? expected.map(({ id }) => live.get(id)) : [],
    );
    expect(host.diagnostics.get()).toMatchObject({
      status,
      installations: expected.map(({ id, origin }) => ({
        ...{ id, status, origin, pluginName: id },
        generation: live.get(id)?.number,
      })),
      bindings: expected.flatMap(({ id, requires }) =>
        requires.map(({ contract }) => ({
          ...{ installation: id, contract },
          provider: providerOf(declared, contract),
        })),
      ),
    });
    expect(new Set(host.inspect().map((item) => item.installation))).toEqual(new Set(live.keys()));
  }

  function verifyEveryFailureWasReceivedOnce(outcome: unknown) {
    const failures = (outcome as DougongError | undefined)?.details?.failures ?? [];
    const received = [...failures.map(({ error }) => error), ...reported];
    expect(received).toHaveLength(thrown.length);
    expect(new Set(received)).toEqual(new Set(thrown));
  }

  async function verifyQuarantine(error: unknown) {
    count('quarantined');
    expect(error).toMatchObject({ code: 'HOST_QUARANTINED' });
    await host.stop();
    verifyEveryFailureWasReceivedOnce(error);
    const retained = new Set(inPhase('failed'));
    for (const { providers } of retained)
      for (const provider of Object.values(providers)) if (provider) retained.add(provider);
    const held = host.inspect().map((item) => `${item.installation}@${item.generation}`);
    expect(held.toSorted()).toEqual(
      Array.from(retained, ({ id, number }) => `${id}@${number}`).toSorted(),
    );
    expect(inPhase('released')).toHaveLength(generations.length - retained.size);
    expect(violations).toEqual([]);
  }

  try {
    while (step++ < stepsPerRun) {
      toggleObserver();
      const isLast = step === stepsPerRun;
      const changes = isLast ? !running : random(running ? 16 : 2);
      thrown = [];
      const outcome = await (changes ? change() : toggleExecution());
      expect(violations).toEqual([]);
      if (inPhase('failed').length) return await verifyQuarantine(outcome);
      expect(reported).toEqual([]);
      verifyEveryFailureWasReceivedOnce(outcome);
      verify();
    }
    expect(inPhase('released')).toHaveLength(generations.length);
  } catch (cause) {
    throw new Error(`Seed ${seed} diverged at step ${step}`, { cause });
  }
}

it('agrees with an independent model through random changes', { timeout: 60_000 }, async () => {
  const outcomes = new Map<string, number>();
  const count = (outcome: string) => outcomes.set(outcome, (outcomes.get(outcome) ?? 0) + 1);
  for (let seed = 1; seed <= runs; seed++) await compareRandomChanges(seed, count);
  expect([...outcomes.keys()].toSorted()).toEqual([
    ...['SERVICE_CONFLICT', 'SERVICE_CYCLE', 'SERVICE_MISSING'],
    ...['cancelled', 'cancelled while stopped', 'committed', 'quarantined', 'restored'],
  ]);
});
