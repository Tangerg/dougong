import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';
import {
  configure,
  createHost,
  definePlugin,
  install,
  remove,
  replace,
  type Failure,
  type HostLogRecord,
  type HostOptions,
  type PlainData,
} from 'dougong';
import { extensionPoint, optional, service } from 'dougong/contracts';
import { change, runningHost } from '../../../shared/test-support/hosts';

const Clock = service<number>('diagnostics/clock');
const Panels = extensionPoint<string>('diagnostics/panels');

it('describes what is installed, who depends on whom and what the Host is doing', async () => {
  const host = createHost({ name: 'editor' });
  expect(host.diagnostics.get()).toEqual({
    name: 'editor',
    status: 'stopped',
    revision: 0,
    installations: [],
    bindings: [],
    failures: [],
  });
  const statuses: unknown[] = [];
  host.diagnostics.subscribe(() => {
    const { status, revision, installations } = host.diagnostics.get();
    statuses.push([status, revision, ...installations.map((row) => row.status)]);
  });

  const clock = definePlugin({
    name: 'clock plugin',
    provides: { clock: Clock },
    setup: () => ({ clock: 1 }),
  });
  const reader = definePlugin({
    name: 'reader plugin',
    requires: { clock: Clock, panels: Panels },
    setup() {},
  });
  await change(
    host,
    install('reader', { plugin: reader }),
    install('clock', { plugin: clock, origin: { package: 'clock', version: '1.0.0' } }),
  );
  await host.start();
  const running = host.diagnostics.get();
  expect(running).toEqual({
    name: 'editor',
    status: 'running',
    revision: 2,
    installations: [
      {
        id: 'reader',
        pluginName: 'reader plugin',
        origin: undefined,
        status: 'running',
        generation: 1,
      },
      {
        id: 'clock',
        pluginName: 'clock plugin',
        origin: { package: 'clock', version: '1.0.0' },
        status: 'running',
        generation: 1,
      },
    ],
    bindings: [{ installation: 'reader', contract: 'diagnostics/clock', provider: 'clock' }],
    failures: [],
  });
  expect(host.diagnostics.get()).toBe(running);

  await change(host, remove('reader'));
  await host.stop();
  expect(statuses).toEqual([
    ['changing', 0],
    ['stopped', 1, 'stopped', 'stopped'],
    ['starting', 1, 'changing', 'changing'],
    ['running', 2, 'running', 'running'],
    ['changing', 2, 'changing', 'running'],
    ['running', 3, 'running'],
    ['stopping', 3, 'changing'],
    ['stopped', 4, 'stopped'],
  ]);
});

it('shows everyone each state, even if a listener begins the next command at once', async () => {
  const clock = definePlugin({
    name: 'clock',
    provides: { clock: Clock },
    setup({ contributions }) {
      contributions.add(Panels, 'clock', 'Clock');
      return { clock: 1 };
    },
  });
  const host = createHost();
  await change(host, install('clock', { plugin: clock }));
  const { diagnostics } = host;
  const panels = host.contributions(Panels);
  const outcomes: Array<Promise<unknown>> = [];
  diagnostics.subscribe(() => {
    if (diagnostics.get().status !== 'running') return;
    const borrow = async () => host.use(Clock, (value) => value);
    outcomes.push(host.stop(), host.stop(), borrow());
  });
  const seen: unknown[] = [];
  diagnostics.subscribe(() => seen.push([diagnostics.get().status, panels.get().length]));
  await host.start();
  expect(await Promise.allSettled(outcomes)).toMatchObject([
    { status: 'fulfilled' },
    { reason: { code: 'HOST_BUSY' } },
    { reason: { code: 'SERVICE_UNAVAILABLE' } },
  ]);
  expect(seen).toEqual([
    ['starting', 0],
    ['running', 1],
    ['stopping', 0],
    ['stopped', 0],
  ]);
});

it('shows what every Instance still holds, even while it starts or stops', async () => {
  const setup = Promise.withResolvers<void>();
  const closing = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  const plugin = definePlugin({
    name: 'plugin',
    async setup({ lifetime }) {
      lifetime.child('window').defer(() => {
        closing.resolve();
        return closed.promise;
      });
      lifetime.defer(() => {});
      await setup.promise;
    },
  });
  const host = createHost();
  await change(host, install('plugin', { plugin }));
  const starting = host.start();
  await vi.waitFor(() =>
    expect(host.inspect()).toEqual([
      {
        installation: 'plugin',
        generation: 1,
        lifetime: {
          label: 'plugin@1',
          phase: 'active',
          work: 1,
          cleanups: 1,
          error: undefined,
          children: [
            {
              label: 'window',
              phase: 'active',
              work: 0,
              cleanups: 1,
              error: undefined,
              children: [],
            },
          ],
        },
      },
    ]),
  );
  setup.resolve();
  await starting;
  const stopping = host.stop();
  await closing.promise;
  expect(host.inspect()).toMatchObject([
    { lifetime: { phase: 'disposing', work: 0, children: [{ phase: 'disposing', cleanups: 1 }] } },
  ]);
  closed.resolve();
  await stopping;
  expect(host.inspect()).toEqual([]);
});

it('shares nothing that one reader could change for the others', async () => {
  const shared: unknown[] = [Clock, Panels, createHost().diagnostics.get().failures];
  const validate = (value: unknown) => ({ value });
  const plugin = definePlugin({
    name: 'panel',
    configuration: { '~standard': { version: 1, vendor: 'test', validate } },
    requires: { clock: optional(Clock) },
    setup({ contributions, metadata }) {
      contributions.add(Panels, 'panel', 'Files');
      shared.push(metadata);
    },
  });
  const partsOf = (value: unknown): unknown[] =>
    typeof value === 'object' && value ? [value, ...Object.values(value).flatMap(partsOf)] : [];
  for (const edit of [install('panel', { plugin }), configure('panel', 1), remove('panel')])
    shared.push(...partsOf(edit));
  const release = { tags: ['stable'], self: {} };
  release.self = release;
  const origin = {
    release,
    foreign: runInNewContext('({ tags: ["beta"] })') as { readonly tags: readonly string[] },
    parsed: JSON.parse('{ "__proto__": { "tags": ["alpha"] } }') as Record<string, PlainData>,
    grouped: Object.groupBy(['nightly'], () => 'tags'),
  };
  const host = await runningHost([install('panel', { plugin, origin })]);
  const failing = { name: 'failing', setup: () => Promise.reject(new Error('setup')) };
  await expect(change(host, install('failing', { plugin: failing }))).rejects.toThrow('failing');
  const snapshot = host.diagnostics.get();
  const { installations, bindings, failures } = snapshot;
  shared.push(host.diagnostics, snapshot, installations, bindings, failures);
  shared.push(installations[0], bindings[0], failures[0]);
  const shown = installations[0]!.origin as typeof origin;
  expect(shown).toEqual(origin);
  shared.push(shown, shown.release, shown.release.tags, shown.foreign.tags, shown.parsed);
  const panels = host.contributions(Panels);
  shared.push(panels, panels.get(), panels.get()[0]);
  shared.push(host.contributions(extensionPoint('diagnostics/unused')).get());
  expect(shared.filter((value) => !Object.isFrozen(value))).toEqual([]);
});

it('shows an origin as it was declared, with its gaps and its shared parts', async () => {
  const listOf = (length: number, items: Readonly<Record<number, PlainData>>) =>
    Object.assign([] as PlainData[], { length }, items);
  const lists = [
    listOf(4, { 0: 'first' }),
    listOf(4, {}),
    listOf(3, { 0: undefined }),
    listOf(4, { 1: 1, 2: undefined }),
  ];
  const origin = { lists, again: lists, self: {} };
  origin.self = origin;
  const plugin = { name: 'panel', setup() {} };
  const host = createHost();
  const installing = await host.plan([install('panel', { plugin, origin })]);
  await host.apply(installing);

  const shapeOf = (list: PlainData) => [(list as []).length, Object.keys(list as [])];
  const shown = host.diagnostics.get().installations[0]!.origin as typeof origin;
  expect(shown.lists.map(shapeOf)).toEqual(lists.map(shapeOf));
  expect(shown.again).toBe(shown.lists);
  expect(shown.self).toBe(shown);
  expect(installing.changes[0]!.origin).toBe(shown);

  const replacing = await host.plan([replace('panel', { plugin, origin: lists[0] })]);
  expect(replacing.changes[0]!.previousOrigin).toBe(shown);
  expect(shapeOf(replacing.changes[0]!.origin)).toEqual([4, ['0']]);
});

it('refuses an origin with a part that a reader could change', () => {
  const plugin = { name: 'panel', setup() {} };
  const parts = [
    ...[new Date(0), new Map(), new Uint8Array(1), new URL('https://example.com')],
    () => {},
  ];
  for (const part of parts) {
    const origin = { release: [part] } as unknown as PlainData;
    expect(() => install('panel', { plugin, origin })).toThrow("'origin.release.0' is neither");
  }
});

it('passes log records and failures on to the object that wants them', async () => {
  class Telemetry implements HostOptions {
    readonly #records: HostLogRecord[] = [];
    readonly #failures: Failure[] = [];
    get name() {
      return 'editor';
    }
    log(record: HostLogRecord) {
      this.#records.push(record);
    }
    onError(failure: Failure) {
      this.#failures.push(failure);
    }
    received() {
      return { records: this.#records, failures: this.#failures };
    }
  }
  const failure = new Error('background');
  const plugin = definePlugin({
    name: 'plugin',
    setup({ lifetime, logger, metadata }) {
      lifetime.spawn(() => Promise.reject(failure));
      logger.info('started', { port: 80 });
      logger.error(new Error('port'));
      expect(metadata).toEqual({
        hostName: 'editor',
        installationId: 'subject',
        pluginName: 'plugin',
        generation: 1,
      });
    },
  });
  const telemetry = new Telemetry();
  const host = await runningHost([install('subject', { plugin })], telemetry);
  await host.stop();
  const instance = { installationId: 'subject', generation: 1 };
  expect(telemetry.received()).toMatchObject({
    records: [
      { level: 'info', message: 'started', details: [{ port: 80 }], instance },
      { level: 'error', message: new Error('port'), details: [], instance },
    ],
    failures: [{ installation: 'subject', error: failure }],
  });
});
