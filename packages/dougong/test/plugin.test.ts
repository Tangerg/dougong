import { expect, it } from 'vitest';
import { install, type AnyPlugin } from 'dougong';
import { event, extensionPoint, optional, service } from 'dougong/contracts';

const setup = () => {};
const Clock = service('plugin/clock');

// A module that was loaded at run time can export anything.
it.each([
  ['nothing', undefined],
  ['a Plugin without a name', { setup }],
  ['a Plugin with an empty name', { name: '', setup }],
  ['a Plugin whose name is not text', { name: 42, setup }],
  ['a Plugin without a setup', { name: 'broken' }],
  ['a configuration that is not a Standard Schema', { name: 'broken', configuration: {}, setup }],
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
