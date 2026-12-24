import type { StandardSchemaV1 } from '@standard-schema/spec';
import { expect, it, vi } from 'vitest';
import {
  configure,
  createHost,
  definePlugin,
  install,
  remove,
  replace,
  type InstallationDeclaration,
} from 'dougong';
import { change, runningHost } from '../../../shared/test-support/hosts';

function recording<T>(configuration?: StandardSchemaV1<T, T>) {
  const received: T[] = [];
  const plugin = definePlugin({
    name: 'recording',
    ...(configuration && { configuration }),
    setup: (_, value: T) => void received.push(value),
  });
  return { plugin, received };
}

it('gives every execution its own copy of what was declared', async () => {
  const declared = () => ({ names: ['first'], since: new Date(0), bytes: Uint8Array.of(1) });
  const spoil = ({ names, since, bytes }: ReturnType<typeof declared>) => {
    names.push('changed');
    since.setFullYear(2000);
    bytes[0] = 9;
  };
  const received: unknown[] = [];
  const plugin = definePlugin({
    name: 'subject',
    setup(_, configuration: ReturnType<typeof declared>) {
      received.push(structuredClone(configuration));
      spoil(configuration);
    },
  });
  const origin = { release: 1 };
  const configuration = declared();
  const installing = install('subject', { plugin, origin, configuration });
  const configuring = configure('subject', configuration);
  spoil(configuration);
  origin.release = 2;
  for (const host of [createHost(), createHost()]) {
    await change(host, installing);
    for (let start = 0; start < 2; start++) {
      await host.start();
      await host.stop();
    }
    await change(host, configuring);
    await host.start();
    expect(host.diagnostics.get().installations).toMatchObject([{ origin: { release: 1 } }]);
    await host.stop();
  }
  expect(received).toEqual(Array.from({ length: 6 }, declared));
});

function rewriteLimits(target: object) {
  for (const part of Object.values(target))
    if (typeof part === 'object' && part) rewriteLimits(part);
  Reflect.set(target, 'limit', 2);
}

it.each(['first', 'last'])(
  'goes by what was declared, even if a slow validator runs %s and the edits are changed meanwhile',
  async (position) => {
    const validated: unknown[] = [];
    const { plugin, received } = recording<{ limit: number }>({
      '~standard': {
        version: 1,
        vendor: 'test',
        validate(value) {
          validated.push(value);
          return { value: value as { limit: number } };
        },
      },
    });
    const validation = Promise.withResolvers<{ value: undefined }>();
    const slow = recording<undefined>({
      '~standard': { version: 1, vendor: 'test', validate: () => validation.promise },
    });
    const before = { plugin, configuration: { limit: 0 } };
    const host = await runningHost([install('replaced', before), install('configured', before)]);
    const configuration = { limit: 1 };
    const edits = [
      install('installed', { plugin, configuration }),
      replace('replaced', { plugin, configuration }),
      configure('configured', configuration),
    ];
    const planning = host.plan(
      edits.toSpliced(position === 'first' ? 0 : 3, 0, install('slow', { plugin: slow.plugin })),
    );
    rewriteLimits({ configuration, edits });
    validation.resolve({ value: undefined });
    await host.apply(await planning);

    const declared = [{ limit: 1 }, { limit: 1 }, { limit: 1 }];
    expect(validated.slice(2)).toEqual(declared);
    expect(received.slice(2)).toEqual(declared);
  },
);

it('shows a schema the declared input every time, even if the schema fills it in', async () => {
  const inputs: unknown[] = [];
  const { plugin } = recording<{ width?: number }>({
    '~standard': {
      version: 1,
      vendor: 'test',
      validate(input) {
        inputs.push(structuredClone(input));
        return { value: Object.assign(input as object, { width: 80 }) };
      },
    },
  });
  const edit = install('subject', { plugin, configuration: {} });
  for (const host of [createHost(), createHost()]) await host.plan([edit]);
  expect(inputs).toEqual([{}, {}]);
});

it('copies all kinds of JavaScript data', async () => {
  const declared: unknown[] = [
    [undefined, null, true, 1, 1n, 'text'],
    [Object(true), Object(1), Object(1n), Object('text')],
    Object.assign([], { length: 2, 1: { nested: true } }),
    new Map([[{ key: 1 }, new Set([new Date(0), /pattern/giu])]]),
    new TypeError('failed'),
    [new ArrayBuffer(2), new DataView(new ArrayBuffer(2)), Uint8Array.of(1, 2, 3).subarray(1)],
  ];
  declared.push(declared);
  const { plugin, received } = recording<unknown>();
  await runningHost([install('subject', { plugin, configuration: declared })]);
  expect(received).toStrictEqual([declared]);
});

it.each([
  ['a function', () => {}],
  ['shared memory', new SharedArrayBuffer(1)],
  ['a view of shared memory', new DataView(new SharedArrayBuffer(1))],
  ['an object of the platform', new Blob(['text'])],
])('refuses %s, wherever it is declared or returned by a schema', async (_, value) => {
  const { plugin } = recording<unknown>();
  let output: unknown = 'text';
  const { plugin: transforming } = recording<unknown>({
    '~standard': { version: 1, vendor: 'test', validate: () => ({ value: output }) },
  });
  const host = await runningHost([install('subject', { plugin: transforming })]);
  const before = host.diagnostics.get();
  const earlier = await host.plan([remove('subject')]);
  const circular = new Set<unknown>([value]);
  circular.add(circular);
  const inError = new Error('failed', { cause: value });
  const inMaps = [new Map([[value, 'as a key']]), new Map([['circular', circular]])];
  const refused = expect.objectContaining({ name: 'DataCloneError' });
  for (const configuration of [value, { list: [value] }, ...inMaps, inError]) {
    const declaration: InstallationDeclaration = { plugin, configuration };
    expect(() => install('new', declaration)).toThrow(refused);
    expect(() => replace('subject', declaration)).toThrow(refused);
    expect(() => configure('subject', configuration)).toThrow(refused);
    output = configuration;
    await expect(host.plan([configure('subject', 'text')])).rejects.toEqual(refused);
  }
  expect(host.diagnostics.get()).toBe(before);
  await host.apply(earlier);
});

it('gives the setup what the schema returned and refuses what it rejected', async () => {
  const validate = vi.fn((input: unknown) =>
    typeof input === 'string'
      ? { value: input.trim() }
      : { issues: [{ message: 'Expected text' }, { message: 'Expected more', path: ['name'] }] },
  );
  const { plugin, received } = recording<string>({
    '~standard': { version: 1, vendor: 'test', validate },
  });
  const refused = install('subject', { plugin, configuration: 42 as never });
  const host = await runningHost([refused, configure('subject', ' text ')]);
  expect(received).toEqual(['text']);

  const neverValidated = install('later', { plugin, configuration: 'later' });
  await expect(host.plan([configure('subject', 42), neverValidated])).rejects.toMatchObject({
    code: 'CONFIGURATION_INVALID',
    message: expect.stringContaining('Expected text'),
    details: {
      installations: ['subject'],
      issues: [{ message: 'Expected text' }, { message: 'Expected more', path: ['name'] }],
    },
  });
  await change(host, install('unrelated', { plugin: recording<void>().plugin }));
  await change(host, remove('unrelated'));
  expect(validate).toHaveBeenCalledTimes(2);
  expect(received).toEqual(['text']);
});
