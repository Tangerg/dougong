import { describe, expect, it, vi } from 'vitest';
import { expectCollected } from '../../../shared/test-support/garbage';
import type { StandardSchemaV1 } from '@standard-schema/spec';
import { captureDataArray, capturePlainRecord } from 'dougong/advanced';
import {
  ConfigurationValidationError,
  captureConfiguration,
  createHost,
  definePlugin,
  type InstallationDeclaration,
} from '../src/index';

function schemaReturning(result: unknown): StandardSchemaV1<unknown, unknown> {
  return {
    '~standard': {
      version: 1,
      vendor: 'test',
      validate: () => result as never,
    },
  };
}

async function validateWith(schema: StandardSchemaV1<unknown, unknown>, configuration: unknown) {
  const plugin = definePlugin({
    name: 'test.configuration-protocol',
    configuration: schema,
    setup: () => undefined,
  });
  const host = createHost();
  const initial = host.change();
  initial.install('configuration', { plugin, configuration });
  return host.plan(initial).then(
    () => undefined,
    (error: unknown) => error,
  );
}

async function configurationSeenBySetup(result: unknown, input?: unknown) {
  const received: unknown[] = [];
  const plugin = definePlugin({
    name: 'configuration',
    configuration: schemaReturning(result),
    setup(_context, configuration) {
      received.push(configuration);
    },
  });
  await using host = createHost();
  const change = host.change();
  change.install('configuration', { plugin, configuration: input });
  await host.apply(await host.plan(change));
  await host.start();
  return received;
}

describe('Plugin configuration validation', () => {
  it.each([false, true])(
    'preserves paired input through installation and replacement (configured: %s)',
    async (configured) => {
      const received: unknown[] = [];
      const schema: StandardSchemaV1<string, number> = {
        '~standard': {
          version: 1,
          vendor: 'test',
          validate: (input) => ({ value: Number(input) }),
        },
      };
      const parsed = definePlugin({
        name: 'configuration.parsed',
        configuration: schema,
        setup(_context, configuration) {
          received.push(configuration);
        },
      });
      const unconfigured = definePlugin({
        name: 'configuration.unconfigured',
        setup(_context, configuration) {
          received.push(configuration);
        },
      });
      const declaration: InstallationDeclaration<typeof parsed | typeof unconfigured> = configured
        ? { plugin: parsed, configuration: '42' }
        : { plugin: unconfigured };
      await using host = createHost();
      const change = host.change();
      const installation = change.install('selected', declaration);

      await host.apply(await host.plan(change));
      await host.start();
      expect(installation.status).toBe('running');
      expect(received).toEqual(configured ? [42] : [undefined]);

      const replacement = configured
        ? { plugin: unconfigured }
        : { plugin: parsed, configuration: '43' };
      const update = host.change();
      update.replace(installation, replacement);
      await host.apply(await host.plan(update));
      expect(received).toEqual(configured ? [42, undefined] : [undefined, 43]);
    },
  );

  it.each([[[]], ['origin'], [null], [1]])(
    'rejects an Installation origin %j that is not a data record',
    (origin) => {
      const change = createHost().change();
      const plugin = definePlugin({ name: 'configuration.origin', setup: () => undefined });
      expect(() => change.install('origin', { plugin, origin: origin as never })).toThrow(
        'Installation origin must be a data record',
      );
    },
  );

  it('validates a staged declaration when Object.prototype contains a configuration', async () => {
    const setup = vi.fn<(value: unknown) => void>();
    const plugin = definePlugin({
      name: 'configuration.own-output',
      configuration: schemaReturning({ value: 'validated' }),
      setup(_context, value) {
        setup(value);
      },
    });
    await using host = createHost();
    const change = host.change();
    change.install('own-output', { plugin, configuration: 'input' });
    let plan;
    const previous = Object.getOwnPropertyDescriptor(Object.prototype, 'configuration');
    Object.defineProperty(Object.prototype, 'configuration', {
      value: 'inherited',
      configurable: true,
      writable: true,
    });
    try {
      plan = await host.plan(change);
    } finally {
      if (previous) Object.defineProperty(Object.prototype, 'configuration', previous);
      else Reflect.deleteProperty(Object.prototype, 'configuration');
    }
    await host.apply(plan);
    await host.start();
    expect(setup).toHaveBeenCalledWith('validated');
  });

  it('keeps the validated output across restarts and releases the staging input', async () => {
    let validatedInput!: WeakRef<object>;
    let validations = 0;
    const validate = (input: unknown) => {
      validations++;
      if (!input || typeof input !== 'object') throw new TypeError('Expected a record');
      validatedInput = new WeakRef(input);
      return { value: Object.keys(input).length };
    };
    const schema: StandardSchemaV1<Record<string, string>, number> = {
      '~standard': { version: 1, vendor: 'test', validate },
    };
    const received: number[] = [];
    const plugin = definePlugin({
      name: 'configuration.summary',
      configuration: schema,
      setup(_context, value) {
        received.push(value);
      },
    });
    await using host = createHost();
    const initial = host.change();
    const installation = initial.install('summary', {
      plugin,
      configuration: { field: 'private' },
    });
    await host.apply(await host.plan(initial));
    await host.start();
    await expectCollected({ validatedInput });
    await host.stop();
    await host.start();
    expect(installation.status).toBe('running');
    expect(received).toEqual([1, 1]);
    expect(validations).toBe(1);
  });

  it.each([
    ['promise', Promise.resolve(1)],
    ['function', () => 1],
    ['date', new Date(0)],
    ['map', new Map()],
    ['set', new Set()],
    ['infinity', Infinity],
    ['NaN', NaN],
    ['bigint', 1n],
    ['symbol', Symbol('configuration')],
    ['sparse array', Array(2)],
    ['sparse array with an inherited default', Object.setPrototypeOf(Array(1), ['default'])],
    ['undefined array item', [undefined]],
  ])('rejects %s outside the immutable configuration value domain', (_label, value) => {
    expect(() => captureConfiguration(value)).toThrow(TypeError);
  });

  it('rejects a live subscription instead of storing an empty configuration record', () => {
    const host = createHost();
    using subscription = host.diagnostics.subscribe(() => undefined);
    const plugin = definePlugin<unknown>({ name: 'resource', setup() {} });
    expect(() =>
      host.change().install('resource', { plugin, configuration: { inputs: [subscription] } }),
    ).toThrow('Resource at configuration.inputs[0]');
    expect(host.installation('resource')).toBeUndefined();
  });

  it('rejects a resource returned by a schema without reading its disposal method', async () => {
    const read = vi.fn<() => AsyncDisposable[typeof Symbol.asyncDispose]>(() => async () => {});
    const resource = Object.defineProperty(['connected'], Symbol.asyncDispose, { get: read });
    await expect(configurationSeenBySetup({ value: { connections: resource } })).rejects.toThrow(
      'Resource at configuration.connections',
    );
    expect(read).not.toHaveBeenCalled();
  });

  it('captures array positions before reading nested records and preserves indexed error paths', () => {
    const reads: string[] = [];
    const input = [
      {
        get label() {
          reads.push('label');
          return 'one';
        },
      },
      'two',
    ];
    Object.defineProperty(input, 1, {
      get() {
        reads.push('second');
        return 'two';
      },
    });
    const captured = captureConfiguration(input);
    expect(reads).toEqual(['second', 'label']);
    expect(captured).toEqual([{ label: 'one' }, 'two']);
    expect(() => captureConfiguration({ slots: [1, [false, Infinity]] })).toThrow(
      'Unsupported configuration value at configuration.slots[1][1]',
    );
    const cycle: unknown[] = [];
    cycle.push({ back: cycle });
    expect(() => captureConfiguration(cycle)).toThrow(
      'Circular configuration at configuration[0].back',
    );
  });

  it('copies records and dense arrays without retaining caller mutation', () => {
    const input = { values: [1, { enabled: true }], optional: undefined };
    const reversed = input.values.toReversed();
    input.values[Symbol.iterator] = () => reversed.values();
    const captured = captureConfiguration(input);
    input.values[0] = 9;
    expect(captured).toEqual({ values: [1, { enabled: true }] });
    expect(Object.isFrozen(captured)).toBe(true);
    expect(Object.isFrozen((captured as { values: unknown }).values)).toBe(true);
    expect(captureConfiguration(undefined)).toBeUndefined();
    expect(captureConfiguration(null)).toBeNull();
    expect(captureConfiguration('text')).toBe('text');
    expect(captureConfiguration(false)).toBe(false);
  });

  it('captures mutable schema output before setup receives its deeply readonly view', async () => {
    interface Output {
      nested: { count: number };
      values: number[];
    }
    const output: Output = { nested: { count: 1 }, values: [1, 2] };
    const validate = vi.fn<StandardSchemaV1<string, Output>['~standard']['validate']>(() => ({
      value: output,
    }));
    const schema: StandardSchemaV1<string, Output> = {
      '~standard': { version: 1, vendor: 'test', validate },
    };
    const received = vi.fn<(configuration: unknown) => void>();
    const plugin = definePlugin({
      name: 'configuration.readonly-output',
      configuration: schema,
      setup(_context, configuration) {
        expect(Object.isFrozen(configuration)).toBe(true);
        expect(Object.isFrozen(configuration.nested)).toBe(true);
        expect(Object.isFrozen(configuration.values)).toBe(true);
        received(configuration);
      },
    });
    await using host = createHost();
    const change = host.change();
    change.install('configured', { plugin, configuration: 'input' });
    const plan = await host.plan(change);
    output.nested.count = 9;
    output.values.push(3);
    await host.apply(plan);
    await host.start();
    expect(validate).toHaveBeenCalledExactlyOnceWith('input');
    expect(received).toHaveBeenCalledExactlyOnceWith({ nested: { count: 1 }, values: [1, 2] });
  });

  it('rejects cycles but permits shared data', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => captureConfiguration(cyclic)).toThrow(/Circular configuration/);
    const shared = { enabled: true };
    const configuration = captureConfiguration({ options: shared, presets: [shared] }) as {
      readonly options: { readonly enabled: boolean };
      readonly presets: ReadonlyArray<{ readonly enabled: boolean }>;
    };
    shared.enabled = false;

    expect(configuration.options).toEqual({ enabled: true });
    expect(configuration.presets[0]).toBe(configuration.options);
    expect(Object.isFrozen(configuration.options)).toBe(true);
  });

  it('captures an enumerable getter once as an immutable configuration value', () => {
    const read = vi.fn<() => string>(() => 'first');
    const shared = {
      get name() {
        return read();
      },
      [Symbol('metadata')]: () => undefined,
    };
    Object.defineProperty(shared, 'internal', { value: () => undefined });
    const captured = captureConfiguration([shared, shared]) as ReadonlyArray<object>;
    read.mockReturnValue('second');
    expect(captured).toEqual([{ name: 'first' }, { name: 'first' }]);
    expect(captured[1]).toBe(captured[0]);
    expect(Object.getOwnPropertyDescriptor(captured[0]!, 'name')).toEqual({
      value: 'first',
      writable: false,
      enumerable: true,
      configurable: false,
    });
    expect(read).toHaveBeenCalledOnce();
  });

  it('reuses captured subtrees while taking a fresh snapshot of external frozen records', () => {
    let revision = 1;
    const source = Object.freeze({
      get revision() {
        return revision;
      },
    });
    const first = captureConfiguration({ source }) as {
      readonly source: { readonly revision: number };
    };
    revision++;
    const second = captureConfiguration({ source, prior: first.source }) as {
      readonly source: { readonly revision: number };
      readonly prior: object;
    };
    expect(first.source.revision).toBe(1);
    expect(second.source.revision).toBe(2);
    expect(second.prior).toBe(first.source);
    expect(captureConfiguration(first)).toBe(first);
  });

  it('shares completed data snapshots without trusting mutable members of a shallow copy', () => {
    const tags = captureDataArray(['stable', 'public'], 'tags');
    const metadata = capturePlainRecord(
      { tags, weight: 0, enabled: false, note: null },
      'metadata',
    );
    const external = { revision: 1 };
    const record = capturePlainRecord({ metadata, external }, 'settings');
    const items = captureDataArray([metadata, external], 'items');
    const captured = captureConfiguration({ record, items }) as {
      readonly record: typeof record;
      readonly items: typeof items;
    };
    external.revision++;
    expect(captured.record).not.toBe(record);
    expect(captured.record.external).toEqual({ revision: 1 });
    expect(captured.items[1]).toBe(captured.record.external);
    expect(captured.record.metadata).toBe(metadata);
    expect(captured.items[0]).toBe(metadata);
    expect(captureConfiguration(tags)).toBe(tags);
  });

  it('still applies the configuration value domain to frozen data copies', () => {
    const record = capturePlainRecord({ absent: undefined }, 'options');
    expect(captureConfiguration(record)).not.toHaveProperty('absent');
    expect(() => captureConfiguration(captureDataArray([undefined], 'holes'))).toThrow(TypeError);
    expect(() => captureConfiguration(capturePlainRecord({ weight: Infinity }, 'options'))).toThrow(
      TypeError,
    );
  });

  it('captures deeply nested records and arrays without the JavaScript call stack', () => {
    let value: unknown = 'leaf';
    for (let index = 0; index < 6000; index++) value = { child: [value] };
    let copy = captureConfiguration(value);
    for (let index = 0; index < 6000; index++) {
      const record = copy as { child: readonly [typeof copy] };
      if (!Object.isFrozen(record) || !Object.isFrozen(record.child))
        throw new Error('Mutable configuration');
      [copy] = record.child;
    }
    expect(copy).toBe('leaf');
  });

  it('rejects unsupported input before planning can execute setup', () => {
    const setup = vi.fn<() => undefined>(() => undefined);
    const plugin = definePlugin<unknown>({ name: 'configuration', setup });
    expect(() =>
      createHost()
        .change()
        .install('configuration', { plugin, configuration: Promise.resolve(1) }),
    ).toThrow('configuration must be a plain record');
    expect(setup).not.toHaveBeenCalled();
  });

  it('awaits validation while rejecting a Promise as the validated value', async () => {
    const failure = await validateWith(
      schemaReturning(Promise.resolve({ value: Promise.resolve(1) })),
      'input',
    );
    expect(failure).toBeInstanceOf(TypeError);
    expect(failure).toMatchObject({ message: 'configuration must be a plain record' });
  });

  it('treats an explicitly empty issue list as a rejection, not a success', async () => {
    const failure = await validateWith(schemaReturning({ issues: [] }), 1);

    expect(failure).toBeInstanceOf(ConfigurationValidationError);
    expect(failure).toMatchObject({ code: 'CONFIGURATION_INVALID', issues: [] });
  });

  it('keeps the committed plugin running when its replacement returns an invalid validation result', async () => {
    const setups: unknown[] = [];
    await using host = createHost();
    const initial = host.change();
    const installation = initial.install('configured', {
      plugin: definePlugin({
        name: 'working',
        configuration: schemaReturning({ value: 'committed' }),
        setup(_context, value) {
          setups.push(value);
        },
      }),
      configuration: 'initial',
    });
    await host.apply(await host.plan(initial));
    await host.start();
    const revision = host.stateRevision;
    for (const result of [
      { success: false, error: 'invalid input' },
      42,
      { issues: 'wrong type' },
      { issues: null, value: 'unvalidated' },
      { issues: [null] },
      { issues: [{ message: 42 }] },
      { issues: [{ message: 'bad field', path: 'field' }] },
      { issues: [{ message: 'bad field', path: [{ key: {} }] }] },
      Promise.resolve({ issues: [{ message: 'first' }, {}], value: 'unvalidated' }),
    ]) {
      const change = host.change();
      change.replace(installation, {
        plugin: definePlugin({
          name: 'replacement',
          configuration: schemaReturning(result),
          setup() {},
        }),
        configuration: 'input',
      });
      await expect(host.plan(change)).rejects.toBeInstanceOf(TypeError);
      expect(host.stateRevision).toBe(revision);
      expect(installation.status).toBe('running');
    }
    expect(setups).toEqual(['committed']);
  });

  it.each([false, true])(
    'honors inherited Standard Schema issues before a competing value (async: %s)',
    async (asynchronous) => {
      const issues = vi.fn<() => ReadonlyArray<StandardSchemaV1.Issue>>(() => [
        { message: 'Configuration must be rejected' },
      ]);
      class RejectedResult implements StandardSchemaV1.FailureResult {
        readonly value = 7;
        get issues() {
          return issues();
        }
      }
      const result = new RejectedResult();
      const schema: StandardSchemaV1<unknown, number> = {
        '~standard': {
          version: 1,
          vendor: 'test',
          validate: () => (asynchronous ? Promise.resolve(result) : result),
        },
      };
      const setup = vi.fn<() => void>();
      await using host = createHost();
      const initial = host.change();
      initial.install('configuration', {
        plugin: definePlugin({ name: 'configuration', configuration: schema, setup }),
      });
      await expect(host.plan(initial)).rejects.toMatchObject({
        code: 'CONFIGURATION_INVALID',
        issues: [{ message: 'Configuration must be rejected' }],
      });
      expect(setup).not.toHaveBeenCalled();
      expect(issues).toHaveBeenCalledOnce();
    },
  );

  it.each([7, undefined])('captures inherited success members once (value: %s)', async (value) => {
    const readValue = vi.fn<() => number | undefined>(() => value);
    const readIssues = vi.fn<() => undefined>(() => undefined);
    class AcceptedResult implements StandardSchemaV1.SuccessResult<number | undefined> {
      get value() {
        return readValue();
      }
      get issues() {
        return readIssues();
      }
    }
    expect(await configurationSeenBySetup(new AcceptedResult())).toEqual([value]);
    expect(readIssues).toHaveBeenCalledOnce();
    expect(readValue).toHaveBeenCalledOnce();
  });

  it.each(['issues', 'value'])("propagates a result's failing %s accessor once", async (field) => {
    const failure = new Error('Validation result is unreadable');
    const read = vi.fn<() => never>(() => {
      throw failure;
    });
    const result: unknown = Object.create(Object.defineProperty({}, field, { get: read }));
    expect(await validateWith(schemaReturning(result), undefined)).toBe(failure);
    expect(read).toHaveBeenCalledOnce();
  });

  it('accepts a callable result without invoking it as configuration or validation', async () => {
    const callable = vi.fn<() => void>();
    const result = Object.assign(callable, { value: 7 });
    expect(await configurationSeenBySetup(result)).toEqual([7]);
    expect(callable).not.toHaveBeenCalled();
  });
});
