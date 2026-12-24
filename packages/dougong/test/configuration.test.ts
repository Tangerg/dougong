import type { StandardSchemaV1 } from '@standard-schema/spec';
import { expect, it, vi } from 'vitest';
import { configure, createHost, definePlugin, install, remove, replace } from 'dougong';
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
  const { plugin, received } = recording<{ readonly names: string[]; readonly since: Date }>();
  const input = { names: ['first'], since: new Date(0) };
  const origin = { release: 1 };
  const edit = install('subject', { plugin, origin, configuration: input });
  input.names.push('late');
  origin.release = 2;
  const host = await runningHost([edit]);
  expect(host.diagnostics.get().installations).toMatchObject([{ origin: { release: 1 } }]);
  received[0]!.names.push('changed by the Plugin');
  received[0]!.since.setFullYear(2000);
  await host.stop();
  await host.start();
  const next = { names: ['second'], since: new Date(1) };
  const configured = configure('subject', next);
  next.names.push('late');
  await change(host, configured);

  expect(received.slice(1)).toEqual([
    { names: ['first'], since: new Date(0) },
    { names: ['second'], since: new Date(1) },
  ]);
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

it('accepts data only, whether it is declared or comes from a schema', async () => {
  const functions = { onClick() {} };
  const { plugin } = recording<unknown>();
  expect(() => install('subject', { plugin, configuration: functions })).toThrow(
    expect.objectContaining({ name: 'DataCloneError' }),
  );
  const transforming = recording<unknown>({
    '~standard': { version: 1, vendor: 'test', validate: () => ({ value: functions }) },
  });
  const edit = install('subject', { plugin: transforming.plugin, configuration: 'text' });
  await expect(createHost().plan([edit])).rejects.toMatchObject({ name: 'DataCloneError' });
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
