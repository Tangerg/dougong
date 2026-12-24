import { setImmediate } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import {
  configure,
  createHost,
  definePlugin,
  install,
  remove,
  replace,
  type AnyPlugin,
  type Host,
  type PluginContext,
} from 'dougong';
import { event, extensionPoint, optional, service } from 'dougong/contracts';
import { change, runningHost } from '../../../shared/test-support/hosts';

const Database = service<string>('host/database');
const Search = service<string>('host/search');
const Commands = extensionPoint<string>('host/commands');
const Closed = event<void>('host/closed');

function recorded(
  steps: string[],
  name: string,
  parts: Partial<Pick<AnyPlugin, 'requires' | 'provides'>> & {
    readonly start?: (context: PluginContext) => unknown;
    readonly stop?: () => unknown;
  } = {},
): AnyPlugin {
  const { start, stop, requires = {}, provides = {} } = parts;
  return {
    name,
    requires,
    provides,
    async setup(context: PluginContext) {
      steps.push(`+${name}`);
      context.lifetime.defer(async () => {
        await stop?.();
        steps.push(`-${name}`);
      });
      await start?.(context);
      return Object.fromEntries(Object.keys(provides).map((alias) => [alias, name]));
    },
  };
}

const installAll = (plugins: readonly AnyPlugin[]) =>
  plugins.map((plugin) => install(plugin.name, { plugin }));

describe('running', () => {
  it('starts providers first and stops consumers first, whatever the declaration order', async () => {
    const steps: string[] = [];
    const host = createHost();
    await change(
      host,
      ...installAll([
        recorded(steps, 'page', { requires: { search: Search } }),
        recorded(steps, 'search', {
          requires: { database: Database },
          provides: { search: Search },
        }),
        recorded(steps, 'database', { provides: { database: Database } }),
      ]),
    );
    expect(steps).toEqual([]);
    await host.start();
    await host.start();
    expect(steps).toEqual(['+database', '+search', '+page']);
    await host.stop();
    const stopped = host.diagnostics.get();
    await host.stop();
    expect(host.diagnostics.get()).toBe(stopped);
    expect(steps.slice(3)).toEqual(['-page', '-search', '-database']);
  });

  it('starts each setup as soon as its own providers are ready', async () => {
    const steps: string[] = [];
    const slow = Promise.withResolvers<void>();
    const starting = runningHost(
      installAll([
        recorded(steps, 'slow', { start: () => slow.promise }),
        recorded(steps, 'database', { provides: { database: Database } }),
        recorded(steps, 'page', { requires: { database: Database } }),
      ]),
    );
    await vi.waitFor(() => expect(steps).toEqual(['+slow', '+database', '+page']));
    slow.resolve();
    await starting;
  });

  it('restarts only what changes and what depends on it', async () => {
    const steps: string[] = [];
    const database = recorded(steps, 'database', { provides: { database: Database } });
    const host = await runningHost(
      installAll([
        database,
        recorded(steps, 'search', {
          requires: { database: optional(Database) },
          provides: { search: Search },
        }),
        recorded(steps, 'page', { requires: { search: Search } }),
        recorded(steps, 'other'),
      ]),
    );
    const edit = replace('database', { plugin: database });
    for (const _ of ['once', 'again']) {
      steps.length = 0;
      await change(host, edit);
      expect(steps).toEqual(['-page', '-search', '-database', '+database', '+search', '+page']);
    }
  });

  it('is not limited by the length of a chain of dependencies', async () => {
    const link = (index: number) => service<number>(`host/link ${index}`);
    let released = 0;
    const chain = Array.from({ length: 10_000 }, (_, index) => {
      const plugin: AnyPlugin = {
        name: 'link',
        requires: index ? { previous: link(index - 1) } : {},
        provides: { own: link(index) },
        setup({ lifetime }: PluginContext) {
          lifetime.defer(() => released++);
          return { own: index };
        },
      };
      return install(`${index}`, { plugin });
    });
    const host = await runningHost(chain.reverse());
    await host.stop();
    expect(released).toBe(chain.length);
  });

  it('refuses a setup that does not return what it declared', async () => {
    const host = createHost();
    const plugin: AnyPlugin = { name: 'empty', provides: { database: Database }, setup() {} };
    await change(host, install('empty', { plugin }));
    await expect(host.start()).rejects.toMatchObject({
      code: 'TRANSITION_FAILED',
      cause: {
        code: 'PROVIDES_INVALID',
        details: { contract: 'host/database', installations: ['empty'] },
      },
    });
  });
});

describe('a command that fails', () => {
  it('brings back the previous declarations with their validated configuration', async () => {
    const steps: string[] = [];
    const validate = vi.fn((value: unknown) => ({ value: `valid ${String(value)}` }));
    const page = definePlugin({
      name: 'page',
      configuration: { '~standard': { version: 1, vendor: 'test', validate } },
      requires: { database: optional(Database) },
      setup: ({ dependencies }, configuration: string) =>
        void steps.push(`page ${configuration} ${dependencies.database}`),
    });
    const database = recorded(steps, 'database', { provides: { database: Database } });
    const host = await runningHost([
      install('database', { plugin: database, origin: 'v1' }),
      install('page', { plugin: page, configuration: 'input' }),
      install('other', { plugin: recorded(steps, 'other') }),
    ]);
    const before = host.diagnostics.get();
    steps.length = 0;

    const failure = new Error('setup');
    const broken = recorded(steps, 'broken', {
      provides: { database: Database },
      start: () => Promise.reject(failure),
    });
    const plan = await host.plan([
      replace('database', { plugin: broken, origin: 'v2' }),
      install('new', { plugin: recorded(steps, 'new') }),
    ]);
    await expect(host.apply(plan)).rejects.toMatchObject({
      code: 'TRANSITION_FAILED',
      cause: failure,
      details: {
        installations: ['database'],
        failures: [{ installation: 'database', error: failure }],
      },
    });
    expect(steps).toEqual([
      ...['-database', '+broken', '+new', '-new', '-broken'],
      ...['+database', 'page valid input database'],
    ]);
    expect(validate).toHaveBeenCalledOnce();
    expect(host.use(Database, (name) => name)).toBe('database');
    expect(host.diagnostics.get()).toMatchObject({
      status: 'running',
      revision: before.revision,
      installations: [{ origin: 'v1' }, { id: 'page' }, { id: 'other', generation: 1 }],
      failures: [{ installation: 'database', error: failure }],
    });

    await expect(host.apply(plan)).rejects.toMatchObject({ cause: failure });
    await change(host, configure('page', 'other input'));
    expect(host.diagnostics.get().failures).toEqual([]);
  });

  it('reports every setup that failed on its own, not those it cancelled', async () => {
    const steps: string[] = [];
    const failures = [new Error('first'), new Error('second')];
    const host = createHost();
    await change(
      host,
      ...installAll([
        recorded(steps, 'first', { start: () => Promise.reject(failures[0]) }),
        recorded(steps, 'second', {
          async start({ lifetime }) {
            await new Promise((resolve) => lifetime.signal.addEventListener('abort', resolve));
            throw failures[1];
          },
        }),
        recorded(steps, 'cooperative', {
          start: ({ lifetime }) =>
            new Promise((_, reject) => {
              lifetime.signal.addEventListener('abort', () => reject(lifetime.signal.reason));
            }),
        }),
        recorded(steps, 'waiting', { requires: { database: Database } }),
        recorded(steps, 'database', {
          provides: { database: Database },
          start: () => setImmediate(),
        }),
      ]),
    );
    await expect(host.start()).rejects.toMatchObject({
      code: 'TRANSITION_FAILED',
      cause: { errors: failures },
      details: { installations: ['first', 'second'] },
    });
    expect(steps).not.toContain('+waiting');
    expect(host.diagnostics.get().status).toBe('stopped');
    expect(host.inspect()).toEqual([]);
  });
});

describe('cancellation', () => {
  function waitingForAbort(steps: string[], name: string, started: () => void) {
    return recorded(steps, name, {
      async start({ lifetime }) {
        started();
        await new Promise((_, reject) => {
          lifetime.signal.addEventListener('abort', () => reject(lifetime.signal.reason));
        });
      },
    });
  }

  it('stops what a command started, runs the previous state again and rejects with the reason', async () => {
    const steps: string[] = [];
    const host = await runningHost(installAll([recorded(steps, 'page')]));
    const controller = new AbortController();
    const started = Promise.withResolvers<void>();
    const plan = await host.plan([
      remove('page'),
      ...installAll([waitingForAbort(steps, 'slow', started.resolve)]),
    ]);
    const applying = host.apply(plan, controller.signal);
    await started.promise;
    const reason = new Error('the user left');
    controller.abort(reason);
    await expect(applying).rejects.toBe(reason);
    expect(steps).toEqual(['+page', '-page', '+slow', '-slow', '+page']);
    expect(host.diagnostics.get()).toMatchObject({ status: 'running', failures: [] });
  });

  it('leaves everything alone when the signal has already aborted', async () => {
    const steps: string[] = [];
    const host = await runningHost(installAll([recorded(steps, 'page')]));
    const plan = await host.plan([remove('page')]);
    const aborted = AbortSignal.abort();
    await expect(host.apply(plan, aborted)).rejects.toBe(aborted.reason);
    expect(steps).toEqual(['+page']);
    await host.apply(plan, new AbortController().signal);
    expect(steps).toEqual(['+page', '-page']);
  });

  it('also counts while the previous Instances are still stopping', async () => {
    const steps: string[] = [];
    const controller = new AbortController();
    const page = recorded(steps, 'page', { stop: () => controller.abort() });
    const host = await runningHost(installAll([page]));
    const plan = await host.plan([remove('page'), ...installAll([recorded(steps, 'new')])]);
    await expect(host.apply(plan, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(steps).toEqual(['+page', '-page', '+page']);
  });

  it('has the same effect while nothing is running', async () => {
    const host = createHost();
    const before = host.diagnostics.get();
    const plan = await host.plan(installAll([recorded([], 'page')]));
    const controller = new AbortController();
    const reason = new Error('the user left');
    const applying = host.apply(plan, controller.signal);
    expect(host.diagnostics.get().status).toBe('changing');
    controller.abort(reason);
    await expect(applying).rejects.toBe(reason);
    expect(host.diagnostics.get()).toEqual(before);
    await host.apply(plan);
    expect(host.diagnostics.get()).toMatchObject({ revision: 1, installations: [{ id: 'page' }] });
  });

  it('comes too late once the command has committed', async () => {
    const host = await runningHost([]);
    const controller = new AbortController();
    host.diagnostics.subscribe(() => {
      if (host.diagnostics.get().installations.length) controller.abort();
    });
    await host.apply(await host.plan(installAll([recorded([], 'page')])), controller.signal);
    expect(controller.signal.aborted).toBe(true);
    expect(host.diagnostics.get()).toMatchObject({ status: 'running', failures: [] });
  });
});

describe('one command at a time', () => {
  it('refuses another command instead of making it wait', async () => {
    let host!: Host;
    const outcomes: unknown[] = [];
    const nested = definePlugin({
      name: 'nested',
      setup: async () => void outcomes.push(await host.stop().catch((error: unknown) => error)),
    });
    host = createHost();
    await change(host, install('nested', { plugin: nested }));
    const starting = host.start();
    await expect(host.stop()).rejects.toMatchObject({ code: 'HOST_BUSY' });
    await starting;
    expect(outcomes).toMatchObject([{ code: 'HOST_BUSY' }]);
    expect(host.diagnostics.get().status).toBe('running');
  });

  it('never stops what is in use', async () => {
    const steps: string[] = [];
    const host = await runningHost(
      installAll([
        recorded(steps, 'database', { provides: { database: Database } }),
        recorded(steps, 'other'),
      ]),
    );
    const finish = Promise.withResolvers<void>();
    const borrowing = host.use(Database, async (database) => {
      await finish.promise;
      return database;
    });
    const busy = { code: 'HOST_BUSY', details: { installations: ['database'] } };
    await expect(host.stop()).rejects.toMatchObject(busy);
    await expect(host.use(Database, () => host.stop())).rejects.toMatchObject(busy);
    await change(host, remove('other'));
    expect(steps).toEqual(['+database', '+other', '-other']);
    finish.resolve();
    await expect(borrowing).resolves.toBe('database');
    await host.stop();
  });
});

describe('a result that has to be awaited', () => {
  const Refresh = event<void>('host/refresh');

  function foreignPromise(): PromiseWithResolvers<string> {
    return runInNewContext('Promise.withResolvers()');
  }

  function lazyQuery() {
    const { promise, resolve } = Promise.withResolvers<string>();
    let begun = false;
    const query: PromiseLike<string> = {
      // oxlint-disable-next-line unicorn/no-thenable -- A lazy query is a thenable.
      then(onfulfilled, onrejected) {
        if (begun) throw new Error('The query ran twice');
        begun = true;
        return promise.then(onfulfilled, onrejected);
      },
    };
    return { promise: query, resolve };
  }

  it.each([
    ['a Promise of another realm', foreignPromise],
    ['a lazy query', lazyQuery],
  ])('keeps its Plugin in use until then: %s', async (_, open) => {
    let events!: PluginContext['events'];
    let refreshing: PromiseLike<string> | undefined;
    const owner = recorded([], 'owner', {
      provides: { database: Database },
      start(context) {
        ({ events } = context);
        events.on(Refresh, () => refreshing);
        context.contributions.add(Commands, 'query', 'Query');
      },
    });
    const host = await runningHost(installAll([owner]));
    const query = { installation: 'owner', key: 'query' };
    const borrowers = [
      (rows: PromiseLike<string>) => host.use(Database, () => rows),
      (rows: PromiseLike<string>) => host.contributions(Commands).use(query, () => rows),
      (rows: PromiseLike<string>) => {
        refreshing = rows;
        return events.emit(Refresh);
      },
    ];
    for (const borrow of borrowers) {
      const { promise, resolve } = open();
      const borrowing = borrow(promise);
      await expect(host.stop()).rejects.toMatchObject({ code: 'HOST_BUSY' });
      resolve('rows');
      await borrowing;
    }
    await host.stop();
  });

  it.each([
    ['a Promise of another realm', foreignPromise],
    ['a lazy query', lazyQuery],
  ])('arrives as a Promise, with a provider or without: %s', async (_, open) => {
    const host = await runningHost(
      installAll([recorded([], 'database', { provides: { database: Database } })]),
    );
    for (const service of [optional(Database), optional(Search)]) {
      const { promise, resolve } = open();
      const rows = host.use(service, () => promise);
      expect(rows).toBeInstanceOf(Promise);
      resolve('rows');
      await expect(rows).resolves.toBe('rows');
    }
  });
});

describe('use', () => {
  it('returns what the callback returns and ends the loan when it throws', async () => {
    const host = await runningHost(
      installAll([recorded([], 'database', { provides: { database: Database } })]),
    );
    expect(host.use(Database, (name) => name.length)).toBe(8);
    await expect(host.use(Database, (name) => Promise.resolve(name))).resolves.toBe('database');
    const failure = new Error('borrower');
    expect(() =>
      host.use(Database, () => {
        throw failure;
      }),
    ).toThrow(failure);
    await expect(host.use(Database, () => Promise.reject(failure))).rejects.toBe(failure);
    await host.stop();
  });

  it('tells a missing Service from an unavailable one', async () => {
    const host = createHost();
    const unavailable = expect.objectContaining({
      code: 'SERVICE_UNAVAILABLE',
      details: { contract: 'host/database' },
    });
    const read = () => host.use(optional(Database), (name) => name ?? 'missing');
    expect(read).toThrow(unavailable);
    await host.start();
    expect(read()).toBe('missing');
    expect(() => host.use(Database, () => {})).toThrow(unavailable);

    const starting = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const database = recorded([], 'database', {
      provides: { database: Database },
      start() {
        starting.resolve();
        return finish.promise;
      },
    });
    const installing = change(host, install('database', { plugin: database }));
    await starting.promise;
    expect(read()).toBe('missing');
    finish.resolve();
    await installing;
    expect(read()).toBe('database');
    const stopping = host.stop();
    expect(read).toThrow(unavailable);
    await stopping;
  });
});

describe('quarantine', () => {
  it('stops everything when a cleanup fails, but nothing that is still needed', async () => {
    const steps: string[] = [];
    const failure = new Error('cleanup');
    const late = new Error('late');
    const onError = vi.fn<() => void>();
    const host = await runningHost(
      installAll([
        recorded(steps, 'database', {
          provides: { database: Database },
          start: ({ contributions }) => contributions.add(Commands, 'query', 'Query'),
        }),
        recorded(steps, 'search', {
          requires: { database: Database },
          provides: { search: Search },
          stop: () => Promise.reject(failure),
        }),
        recorded(steps, 'page', { requires: { search: Search } }),
        recorded(steps, 'other', { stop: () => Promise.reject(late) }),
      ]),
      { onError },
    );
    steps.length = 0;
    const removing = await host.plan([remove('page'), remove('search')]);
    await expect(host.apply(removing)).rejects.toMatchObject({
      code: 'HOST_QUARANTINED',
      cause: failure,
      details: { installations: ['search'] },
    });
    expect(host.diagnostics.get()).toMatchObject({
      status: 'quarantined',
      installations: Array.from({ length: 4 }, () => ({ status: 'quarantined' })),
      failures: [{ installation: 'search', error: failure }],
    });
    expect(() => host.use(Database, () => {})).toThrow(
      expect.objectContaining({ code: 'SERVICE_UNAVAILABLE' }),
    );
    expect(host.contributions(Commands).get()).toEqual([]);
    for (const command of [host.start(), host.plan([]), host.apply(removing)])
      await expect(command).rejects.toMatchObject({ code: 'HOST_QUARANTINED', cause: failure });

    await host.stop();
    expect(steps).toEqual(['-page']);
    const holding = host.inspect().map(({ installation }) => installation);
    expect(holding.toSorted()).toEqual(['database', 'other', 'search']);
    expect(onError).toHaveBeenCalledExactlyOnceWith({ installation: 'other', error: late });
  });

  it('follows when the previous state does not start again', async () => {
    const steps: string[] = [];
    const errors = [new Error('replacement'), new Error('previous')];
    let starts = 0;
    const page = recorded(steps, 'page', {
      start: () => (starts++ ? Promise.reject(errors[1]) : undefined),
    });
    const host = await runningHost(installAll([page, recorded(steps, 'other')]));
    const broken = recorded(steps, 'broken', { start: () => Promise.reject(errors[0]) });
    await expect(change(host, replace('page', { plugin: broken }))).rejects.toMatchObject({
      code: 'HOST_QUARANTINED',
      cause: { errors },
    });
    await host.stop();
    expect(steps.filter((step) => step.startsWith('+'))).toHaveLength(4);
    expect(steps.filter((step) => step.startsWith('-'))).toHaveLength(4);
    expect(host.inspect()).toEqual([]);
  });

  it('can be waited for by whoever sees it first', async () => {
    const steps: string[] = [];
    const host = await runningHost(
      installAll([
        recorded(steps, 'broken', { stop: () => Promise.reject(new Error('cleanup')) }),
        recorded(steps, 'other', {
          start: ({ lifetime }) =>
            lifetime.signal.addEventListener('abort', () => steps.push('abort')),
          stop: () => setImmediate(),
        }),
      ]),
    );
    let stopping: Promise<void> | undefined;
    host.diagnostics.subscribe(() => {
      if (host.diagnostics.get().status !== 'quarantined') return;
      steps.push('quarantined');
      stopping = host.stop();
    });
    await expect(change(host, remove('broken'))).rejects.toMatchObject({
      code: 'HOST_QUARANTINED',
    });
    await stopping;
    expect(steps).toEqual(['+broken', '+other', 'quarantined', 'abort', '-other']);
  });

  it('collects a cleanup that fails while other setups are still ending', async () => {
    const errors = [new Error('setup'), new Error('cleanup')];
    const host = createHost();
    await change(
      host,
      ...installAll([
        recorded([], 'broken', {
          start: () => Promise.reject(errors[0]),
          stop: () => Promise.reject(errors[1]),
        }),
        recorded([], 'slow', { start: () => setImmediate() }),
      ]),
    );
    await expect(host.start()).rejects.toMatchObject({
      code: 'HOST_QUARANTINED',
      cause: { errors },
      details: { installations: ['broken'] },
    });
    await host.stop();
  });

  it('does not make the command wait for a caller that still uses something', async () => {
    const steps: string[] = [];
    const host = await runningHost(
      installAll([
        recorded(steps, 'database', { provides: { database: Database } }),
        recorded(steps, 'broken', { stop: () => Promise.reject(new Error('cleanup')) }),
      ]),
    );
    await host.use(Database, async () => {
      await expect(change(host, remove('broken'))).rejects.toMatchObject({
        code: 'HOST_QUARANTINED',
      });
      expect(steps).not.toContain('-database');
    });
    await host.stop();
    expect(steps).toContain('-database');
  });

  it('releases nothing under a listener that is still running, even if it has closed its Lifetime', async () => {
    const steps: string[] = [];
    let emit!: () => Promise<void>;
    const window = recorded(steps, 'window', {
      start({ events, lifetime }) {
        const child = lifetime.child('window');
        const close = async () => {
          void child.dispose();
          await expect(change(host, remove('broken'))).rejects.toMatchObject({
            code: 'HOST_QUARANTINED',
          });
          await setImmediate();
          expect(steps).not.toContain('-window');
        };
        events.on(Closed, close, child);
        emit = () => events.emit(Closed);
      },
    });
    const broken = recorded(steps, 'broken', {
      stop: () => Promise.reject(new Error('cleanup')),
    });
    const host = await runningHost(installAll([window, broken]));
    await emit();
    await host.stop();
    expect(steps).toContain('-window');
  });
});

it('lets failures nobody receives surface like any other unhandled rejection', async () => {
  const failure = new Error('background');
  const surfaced = Promise.withResolvers<unknown>();
  const listeners = process.listeners('unhandledRejection');
  process.removeAllListeners('unhandledRejection');
  process.once('unhandledRejection', surfaced.resolve);
  try {
    const plugin = definePlugin({
      name: 'plugin',
      setup: ({ lifetime }) => void lifetime.spawn(() => Promise.reject(failure)),
    });
    await runningHost([install('plugin', { plugin })]);
    await expect(surfaced.promise).resolves.toBe(failure);
  } finally {
    for (const listener of listeners) process.on('unhandledRejection', listener);
  }
});
