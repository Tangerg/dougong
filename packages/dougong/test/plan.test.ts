import { describe, expect, it, vi } from 'vitest';
import {
  configure,
  createHost,
  definePlugin,
  install,
  remove,
  replace,
  type Edit,
  type PluginContext,
} from 'dougong';
import {
  extensionPoint,
  optional,
  service,
  type Provision,
  type Requirement,
} from 'dougong/contracts';
import { readableOnce } from '../../../shared/test-support/fields';
import { change, runningHost } from '../../../shared/test-support/hosts';

const Clock = service<{ readonly name: string }>('plan/clock');
const Store = service<string>('plan/store');
const Settings = service<string>('plan/settings');

const clock = (name = 'clock') =>
  definePlugin({ name, provides: { clock: Clock }, setup: () => ({ clock: { name } }) });
const reader = definePlugin({ name: 'reader', requires: { clock: Clock }, setup() {} });
const bystander = definePlugin({ name: 'bystander', setup() {} });

describe('a composition that cannot run', () => {
  const setup = vi.fn<() => never>();
  const cyclic = [
    { name: 'outside', requires: { store: Store }, setup },
    {
      name: 'left',
      requires: { settings: Settings, clock: Clock },
      provides: { store: Store },
      setup,
    },
    { name: 'right', requires: { store: Store }, provides: { clock: Clock }, setup },
    { name: 'settings', provides: { settings: Settings }, setup },
  ] as const;

  it.each([
    {
      code: 'SERVICE_MISSING',
      edits: [install('reader', { plugin: reader })],
      details: { contract: 'plan/clock', installations: ['reader'] },
    },
    {
      code: 'SERVICE_CONFLICT',
      edits: [install('one', { plugin: clock() }), install('two', { plugin: clock() })],
      details: { contract: 'plan/clock', installations: ['one', 'two'] },
    },
    {
      code: 'SERVICE_CYCLE',
      edits: cyclic.map((plugin) => install(plugin.name, { plugin })),
      details: { installations: ['left', 'right', 'left'] },
    },
    {
      code: 'INSTALLATION_CONFLICT',
      edits: [install('same', { plugin: bystander }), install('same', { plugin: bystander })],
      details: { installations: ['same'] },
    },
    {
      code: 'INSTALLATION_MISSING',
      edits: [configure('unknown', 1)],
      details: { installations: ['unknown'] },
    },
  ])('is refused with $code', async ({ code, edits, details }) => {
    const host = createHost();
    await expect(host.plan(edits)).rejects.toMatchObject({ code, details });
    expect(host.diagnostics.get()).toMatchObject({ revision: 0, installations: [] });
    expect(setup).not.toHaveBeenCalled();
  });
});

it('applies edits in order and shows their combined effect', async () => {
  const host = await runningHost([
    install('clock', { plugin: clock(), origin: 'old' }),
    install('reader', { plugin: reader, origin: 'same' }),
    install('bystander', { plugin: bystander, origin: { release: 1 } }),
  ]);

  const plan = await host.plan([
    remove('clock'),
    install('new clock', { plugin: clock('new clock'), origin: 'new' }),
    install('temporary', { plugin: bystander }),
    remove('temporary'),
    replace('bystander', { plugin: bystander, origin: { release: 2 } }),
  ]);
  expect(plan).toEqual({
    revision: host.diagnostics.get().revision,
    changes: [
      { installation: 'clock', kind: 'removed', previousOrigin: 'old' },
      { installation: 'new clock', kind: 'installed', origin: 'new' },
      {
        installation: 'bystander',
        kind: 'updated',
        previousOrigin: { release: 1 },
        origin: { release: 2 },
      },
      {
        installation: 'reader',
        kind: 'restarted',
        previousOrigin: 'same',
        origin: 'same',
        causes: [{ contract: 'plan/clock', previousProvider: 'clock', provider: 'new clock' }],
      },
    ],
    bindings: [{ installation: 'reader', contract: 'plan/clock', provider: 'new clock' }],
  });

  expect(host.use(Clock, ({ name }) => name)).toBe('clock');
  await host.apply(plan);
  expect(host.use(Clock, ({ name }) => name)).toBe('new clock');
  expect(host.diagnostics.get().installations).toMatchObject([
    { id: 'reader' },
    { id: 'bystander', origin: { release: 2 } },
    { id: 'new clock' },
  ]);
});

it('tells why an Installation restarts, one dependency at a time', async () => {
  const store = definePlugin({
    name: 'store',
    provides: { store: Store },
    setup: () => ({ store: 'store' }),
  });
  const settings = definePlugin({
    name: 'settings',
    requires: { store: Store },
    provides: { settings: Settings },
    setup: () => ({ settings: 'settings' }),
  });
  const page = definePlugin({
    name: 'page',
    requires: { panels: extensionPoint('plan/panels'), settings: Settings, clock: optional(Clock) },
    setup() {},
  });
  const host = await runningHost(
    [page, settings, store, bystander].map((plugin) => install(plugin.name, { plugin })),
  );
  const again = { contract: 'plan/settings', previousProvider: 'settings', provider: 'settings' };
  const replacing = await host.plan([replace('store', { plugin: store })]);
  expect(replacing.changes).toEqual([
    { installation: 'store', kind: 'updated' },
    {
      installation: 'settings',
      kind: 'restarted',
      causes: [{ contract: 'plan/store', previousProvider: 'store', provider: 'store' }],
    },
    { installation: 'page', kind: 'restarted', causes: [again] },
  ]);

  const adding = await host.plan([
    configure('settings', undefined),
    install('clock', { plugin: clock() }),
  ]);
  const appeared = { contract: 'plan/clock', previousProvider: undefined, provider: 'clock' };
  expect(adding.changes).toEqual([
    { installation: 'settings', kind: 'updated' },
    { installation: 'clock', kind: 'installed' },
    { installation: 'page', kind: 'restarted', causes: [again, appeared] },
  ]);
});

it('binds an optional Service again whenever its provider appears or leaves', async () => {
  const seen: unknown[] = [];
  const consumer = definePlugin({
    name: 'consumer',
    requires: { clock: optional(Clock) },
    setup: ({ dependencies }) => void seen.push(dependencies.clock?.name),
  });
  const host = await runningHost([install('consumer', { plugin: consumer })]);
  expect(host.diagnostics.get().bindings).toEqual([
    { installation: 'consumer', contract: 'plan/clock', provider: undefined },
  ]);
  await change(host, install('clock', { plugin: clock() }));
  await change(host, remove('clock'));
  expect(seen).toEqual([undefined, 'clock', undefined]);
});

it('orders many layers of shared dependencies at once', async () => {
  const layers = Array.from({ length: 40 }, (_, layer) =>
    ['left', 'right'].map((side) => service<string>(`plan/${side} ${layer}`)),
  );
  const edits = layers.flatMap((services, layer) =>
    services.map((provided) =>
      install(provided.id, {
        plugin: definePlugin({
          name: provided.id,
          requires: Object.fromEntries((layers[layer - 1] ?? []).map((below) => [below.id, below])),
          provides: { provided },
          setup: () => ({ provided: provided.id }),
        }),
      }),
    ),
  );
  const { bindings } = await createHost().plan(edits.reverse());
  expect(bindings).toHaveLength(39 * 4);
});

it('is made only from edits of Core, and reads nothing of any others', async () => {
  const host = await runningHost([install('subject', { plugin: bystander })]);
  const earlier = await host.plan([remove('subject')]);
  const edits = [
    install('new', { plugin: bystander }),
    replace('subject', { plugin: bystander }),
    configure('subject', 1),
    remove('subject'),
  ];
  const read = vi.fn<() => undefined>();
  const written = Object.defineProperties({}, { kind: { get: read }, id: { get: read } });
  for (const foreign of [...edits.map((edit) => ({ ...edit })), written, undefined])
    await expect(host.plan([edits[0]!, foreign as Edit])).rejects.toThrow('Edit 1 was not made by');
  expect(read).not.toHaveBeenCalled();
  await expect(host.plan(readableOnce([edits[0]!]))).resolves.toMatchObject({
    changes: [{ installation: 'new', kind: 'installed' }],
  });
  await host.apply(earlier);
  expect(host.diagnostics.get().installations).toEqual([]);
});

it('belongs to one Host and to the commit it was made for', async () => {
  const host = await runningHost([]);
  const first = await host.plan([install('first', { plugin: bystander })]);
  const second = await host.plan([install('second', { plugin: bystander })]);
  await host.apply(first);

  const relabelled = Object.assign(second, { revision: host.diagnostics.get().revision });
  for (const plan of [first, relabelled, { ...(await host.plan([])) }])
    await expect(host.apply(plan)).rejects.toMatchObject({ code: 'PLAN_STALE' });
  await expect(createHost().apply(await host.plan([]))).rejects.toMatchObject({
    code: 'PLAN_STALE',
    details: {},
  });
  expect(host.diagnostics.get().installations).toHaveLength(1);
});

it('does what was declared, whatever happens to the declared objects afterwards', async () => {
  const requires: Record<string, Requirement> = { clock: Clock };
  const provides: Record<string, Provision> = { value: { ...Store } };
  const schema = {
    version: 1,
    vendor: 'test',
    prefix: 'valid',
    validate(value: unknown) {
      return { value: `${this.prefix} ${String(value)}` };
    },
  } as const;
  const plugin = {
    name: 'store',
    requires,
    provides,
    configuration: { '~standard': schema },
    greeting: 'declared',
    setup({ dependencies }: PluginContext, configuration: string) {
      return { value: `${this.greeting} ${configuration} ${JSON.stringify(dependencies)}` };
    },
  };
  const edits = [
    install('clock', { plugin: clock() }),
    install('store', { plugin, configuration: 'input' }),
  ];
  delete requires['clock'];
  Object.assign(provides['value']!, Settings);
  Object.assign(schema, { validate: () => ({ value: 'changed' }) });
  Object.assign(plugin, { name: 'changed', setup: () => ({}) });
  const host = await runningHost(edits);
  expect(host.use(Store, (value) => value)).toBe('declared valid input {"clock":{"name":"clock"}}');
  expect(host.diagnostics.get().installations).toMatchObject([{}, { pluginName: 'store' }]);
});

it('is refused when the Host changes while it is still being validated', async () => {
  const validation = Promise.withResolvers<{ value: string }>();
  const slow = definePlugin<string>({
    name: 'slow',
    configuration: {
      '~standard': { version: 1, vendor: 'test', validate: () => validation.promise },
    },
    setup() {},
  });
  const host = await runningHost([]);
  const planning = host.plan([install('slow', { plugin: slow, configuration: '' })]);
  await change(host, install('fast', { plugin: bystander }));
  validation.resolve({ value: '' });
  await expect(planning).rejects.toMatchObject({ code: 'PLAN_STALE' });
});

it('stops waiting for a validator when the caller cancels', async () => {
  const stuck = definePlugin<string>({
    name: 'stuck',
    configuration: {
      '~standard': { version: 1, vendor: 'test', validate: () => new Promise(() => {}) },
    },
    setup() {},
  });
  const controller = new AbortController();
  const planning = createHost().plan(
    [install('stuck', { plugin: stuck, configuration: '' })],
    controller.signal,
  );
  controller.abort(new Error('the user left'));
  await expect(planning).rejects.toThrow('the user left');
});

it('commits nothing when the edits cancel each other out', async () => {
  const host = await runningHost([install('bystander', { plugin: bystander })]);
  const before = host.diagnostics.get();
  await change(host, install('temporary', { plugin: bystander }), remove('temporary'));
  expect(host.diagnostics.get()).toBe(before);
});
