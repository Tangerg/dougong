import { expect, it } from 'vitest';
import { definePlugin, install, type AnyPlugin, type PluginContext } from 'dougong';
import { event, extensionPoint, optional, service } from 'dougong/contracts';
import { readableOnce } from '../../../shared/test-support/fields';
import { runningHost } from '../../../shared/test-support/hosts';

const setup = () => {};
const Clock = service<string>('plugin/clock');
const Store = service<string>('plugin/store');

it.each([
  ['nothing', undefined],
  ['a Plugin without a name', { setup }],
  ['a Plugin with an empty name', { name: '', setup }],
  ['a Plugin whose name is not text', { name: 42, setup }],
  ['a Plugin without a setup', { name: 'broken' }],
  ['a configuration that is not a Standard Schema', { name: 'broken', configuration: {}, setup }],
  ['a configuration that is null', { name: 'broken', configuration: null, setup }],
  ['requirements in a Map', { name: 'broken', requires: new Map([['clock', Clock]]), setup }],
  ['provided Services in a list', { name: 'broken', provides: [Clock], setup }],
  ['a requirement that is undefined', { name: 'broken', requires: { x: undefined }, setup }],
  ['a requirement that is not a Contract', { name: 'broken', requires: { clock: 'clock' }, setup }],
  ['a Contract without an id', { name: 'broken', requires: { x: { kind: 'service' } }, setup }],
  ['a required Event', { name: 'broken', requires: { tick: event('plugin/tick') }, setup }],
  ['a provided extension point', { name: 'broken', provides: { x: extensionPoint('x') }, setup }],
  ['a provided optional Service', { name: 'broken', provides: { x: optional(Clock) }, setup }],
])('refuses to install %s', (_, plugin) => {
  expect(() => install('broken', { plugin: plugin as AnyPlugin })).toThrow(
    expect.objectContaining({ code: 'PLUGIN_INVALID' }),
  );
});

it('reads a declaration only once, so that it keeps what it has checked', async () => {
  const clock = definePlugin({
    name: 'clock',
    provides: { clock: Clock },
    setup: () => ({ clock: 'noon' }),
  });
  const schema = {
    version: 1,
    vendor: 'test',
    validate: (input: unknown) => ({ value: JSON.stringify(input) }),
  } as const;
  const store = readableOnce({
    name: 'store',
    configuration: readableOnce({ '~standard': readableOnce(schema) }),
    requires: readableOnce({ clock: readableOnce({ ...Clock }) }),
    provides: readableOnce({ store: readableOnce({ ...Store }) }),
    setup: ({ dependencies }: PluginContext<{ clock: typeof Clock }>, configuration: string) => ({
      store: `${configuration} at ${dependencies.clock}`,
    }),
  });
  const declaration = readableOnce({
    plugin: store,
    origin: readableOnce({ release: 1 }),
    configuration: readableOnce({ size: 2 }),
  });
  const host = await runningHost([
    install('clock', { plugin: clock }),
    install('store', declaration),
  ]);
  expect(host.use(Store, (value) => value)).toBe('{"size":2} at noon');
  expect(host.diagnostics.get().installations).toMatchObject([
    { pluginName: 'clock' },
    { pluginName: 'store', origin: { release: 1 } },
  ]);
});
