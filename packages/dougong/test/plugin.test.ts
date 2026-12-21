import type { StandardSchemaV1 } from '@standard-schema/spec';
import { describe, expect, it, vi } from 'vitest';
import { capturePluginDeclaration } from '../src/advanced';
import { createHost, definePlugin, describePlugin } from '../src/index';
import { event, extensionPoint, optional, service } from 'dougong/contracts';

const value = service<number>('plugin/value');
const items = extensionPoint<number>('plugin/items');
const setup = () => undefined;

describe('Plugin declaration contracts', () => {
  it.each([
    { name: '', setup },
    { name: ' padded ', setup },
    { name: 1, setup },
    { name: 'missing-setup' },
    { name: 'schema', setup, configuration: null },
    { name: 'schema', setup, configuration: {} },
    { name: 'schema', setup, configuration: { '~standard': null } },
    {
      name: 'schema',
      setup,
      configuration: { '~standard': { version: 2, vendor: 'test', validate: setup } },
    },
    {
      name: 'schema',
      setup,
      configuration: { '~standard': { version: 1, vendor: 1, validate: setup } },
    },
    { name: 'schema', setup, configuration: { '~standard': { version: 1, vendor: 'test' } } },
    { name: 'alias', setup, requires: { '': value } },
    { name: 'alias', setup, requires: { ' padded ': value } },
    { name: 'alias', setup, provides: { '': value } },
    { name: 'alias', setup, provides: { ' padded ': value } },
    { name: 'contract', setup, requires: { value: null } },
    { name: 'event', setup, requires: { notice: event<void>('plugin/notice') } },
    { name: 'extension', setup, provides: { items } },
  ])('rejects malformed authoring declaration %j', (declaration) => {
    expect(() => definePlugin(declaration as never)).toThrow(TypeError);
  });

  it('rejects duplicate capability names and cross-role ambiguity within one Contract kind', () => {
    expect(() =>
      definePlugin({ name: 'duplicate', requires: { one: value, two: optional(value) }, setup }),
    ).toThrow(/reference the same Service/);
    expect(() =>
      definePlugin({ name: 'duplicate', requires: { one: items, two: items }, setup }),
    ).toThrow(/reference the same ExtensionPoint/);
    expect(() =>
      definePlugin({
        name: 'duplicate',
        provides: { one: value, two: value },
        setup: () => ({ one: 1, two: 2 }),
      }),
    ).toThrow(/reference the same Service/);
    expect(() =>
      definePlugin({
        name: 'conflict',
        requires: { input: value },
        provides: { output: value },
        setup: () => ({ output: 1 }),
      }),
    ).toThrow(/cannot both require and provide/);
    expect(() =>
      definePlugin({
        name: 'kinds',
        requires: { service: value, contributions: extensionPoint(value.id) },
        setup,
      }),
    ).not.toThrow();
  });

  it('describes aliases in the order of the captured records', () => {
    const aliases = (prefix: string) =>
      new Proxy(
        {
          '1': service<number>(prefix + '/one'),
          '2': service<number>(prefix + '/two'),
          last: service<number>(prefix + '/last'),
        },
        { ownKeys: () => ['last', '2', '1'] },
      );
    const plugin = definePlugin({
      name: 'order',
      requires: aliases('input'),
      provides: aliases('output'),
      setup: () => ({ '1': 1, '2': 2, last: 3 }),
    });
    const descriptor = describePlugin(plugin);
    for (const role of ['requires', 'provides'] as const) {
      expect(descriptor[role].map(({ alias }) => alias)).toEqual(Object.keys(plugin[role]));
    }
  });

  it('reuses a captured configuration protocol when composing Plugin declarations', async () => {
    const validate = vi.fn<(input: unknown) => { value: unknown }>((input) => ({ value: input }));
    const original = definePlugin<unknown>({
      name: 'base',
      configuration: { '~standard': { version: 1, vendor: 'test', validate } },
      setup,
    });
    let composed = original;
    for (let index = 0; index < 10_000; index++) {
      composed = definePlugin({ ...composed, name: 'composed' });
    }
    await using host = createHost();
    const initial = host.change();
    initial.install('composed', { plugin: composed, configuration: 1 });
    await host.apply(await host.plan(initial));
    await host.start();
    expect(validate).toHaveBeenCalledExactlyOnceWith(1);
  });
});

it('publishes the actual schema output through the declared Service', async () => {
  const count = service<number>('authoring/parsed-count');
  const validate = vi.fn<(input: unknown) => { value: number }>((input) => ({
    value: Number(input),
  }));
  const schema: StandardSchemaV1<string, number> = {
    '~standard': { version: 1, vendor: 'authoring', validate },
  };
  const plugin = definePlugin({
    name: 'parsed-count',
    configuration: schema,
    provides: { count },
    setup: (_context, configuration) => ({ count: configuration + 1 }),
  });
  await using host = createHost();
  const initial = host.change();
  initial.install('parsed', { plugin, configuration: '42' });
  await host.apply(await host.plan(initial));
  await host.start();
  expect(await host.use(count, (value) => value)).toBe(43);
  expect(validate).toHaveBeenCalledExactlyOnceWith('42');
});

it('captures an unknown module declaration through the same validation owner', () => {
  const setup = vi.fn<() => void>();
  const input: unknown = { name: 'loaded', setup };
  const captured = capturePluginDeclaration(input);
  expect(captured).toMatchObject({ name: 'loaded', setup, requires: {}, provides: {} });
  expect(Object.isFrozen(captured)).toBe(true);
  expect(capturePluginDeclaration(captured)).toBe(captured);
  expect(setup).not.toHaveBeenCalled();
  expect(() => capturePluginDeclaration({ name: 'invalid', setup: 1 })).toThrow(TypeError);
});

it.each(['defined', 'captured'] as const)(
  'installs a %s declaration and publishes its Service',
  async (ingress) => {
    const count = service<number>('authoring/checked-count');
    const declaration = {
      name: 'checked-count',
      provides: { count },
      setup(_context: unknown, configuration: number) {
        return { count: configuration + 1 };
      },
    };
    const plugin =
      ingress === 'defined' ? definePlugin(declaration) : capturePluginDeclaration(declaration);
    await using host = createHost();
    const initial = host.change();
    initial.install('checked', { plugin, configuration: 42 });
    await host.apply(await host.plan(initial));
    await host.start();
    expect(await host.use(count, (value) => value)).toBe(43);
  },
);

it('requires capture of a copied declaration at every consumer', () => {
  const plugin = definePlugin({ name: 'original', setup() {} });
  const change = createHost().change();
  const installation = change.install('original', { plugin });
  // Object.assign preserves the nominal type in TypeScript even though it creates a new object.
  const copy = Object.assign({}, plugin);
  expect(() => change.install('copy', { plugin: copy })).toThrow('Expected a Plugin captured');
  expect(() => change.replace(installation, { plugin: copy })).toThrow(
    'Expected a Plugin captured',
  );
  expect(() => describePlugin(copy)).toThrow('Expected a Plugin captured');
  expect(describePlugin(definePlugin(copy)).name).toBe('original');
});

it('rejects the Promise protocol output alias at declaration time', () => {
  expect(() =>
    capturePluginDeclaration({
      name: 'boundary.then',
      // oxlint-disable-next-line unicorn/no-thenable -- regression input for the declaration boundary
      provides: { then: service<() => void>('app.then') },
      // oxlint-disable-next-line unicorn/no-thenable -- must be rejected before setup is called
      setup: () => ({ then() {} }),
    }),
  ).toThrow('then');
});
