import type { StandardSchemaV1 } from '@standard-schema/spec';
import { expect, it, vi } from 'vitest';
import { configure, createHost, definePlugin, install, remove } from 'dougong';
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
  if (edit.kind === 'install') (edit.declaration.configuration as typeof input).names.push('late');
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
  const host = await runningHost([install('subject', { plugin, configuration: ' text ' })]);
  expect(received).toEqual(['text']);

  await expect(host.plan([configure('subject', 42)])).rejects.toMatchObject({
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
