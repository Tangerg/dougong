import { describe, expect, it, vi } from 'vitest';
import { createCancellation, createHost, definePlugin, RecordedFailure } from 'dougong';
import {
  createPlatform,
  defineManifest,
  importPlugin,
  memoryLoader,
  PermissionDeniedError,
  allowPermissions,
} from '../src';

import { emptyPlugin, fixture, select } from './fixtures';

const NON_CONCRETE_VERSIONS = ['1', '1.2', '1.2.x', '*', '01.2.3', ' 1.2.3', '1.2.3 '];
const INVALID_RANGES = ['broken', '0.0.0 || broken', '^1.0.0 || >=2.0.0 broken', '1.x.2', '1.*.2'];
const UNENCODABLE = 'part-\ud800';
const declared = (fields: object) => ({ name: 'root', version: '1.0.0', ...fields });
const inherited = (): string[] => Object.setPrototypeOf(Array(1), ['inherited']);

describe('manifest declarations', () => {
  it.each<[string, unknown, string?]>([
    ['null', null],
    ['an array', []],
    ['a Map', new Map()],
    ['null dependencies', declared({ dependencies: null })],
    ['array dependencies', declared({ dependencies: ['^1.0.0'] })],
    ['Map dependencies', declared({ dependencies: new Map([['dependency', '^1.0.0']]) })],
    ['an undeclared field', declared({ extra: true })],
    ...['', ' name', 'name ', UNENCODABLE].map((name): [string, unknown] => [
      `name ${JSON.stringify(name)}`,
      declared({ name }),
    ]),
    ['an unencodable dependency', declared({ dependencies: { [UNENCODABLE]: '*' } })],
    ...NON_CONCRETE_VERSIONS.map((version): [string, unknown] => [
      `version ${JSON.stringify(version)}`,
      declared({ version }),
    ]),
    ...INVALID_RANGES.flatMap((range): [string, unknown][] => [
      [`apiVersion ${JSON.stringify(range)}`, declared({ apiVersion: range })],
      [
        `dependency range ${JSON.stringify(range)}`,
        declared({ dependencies: { dependency: range } }),
      ],
    ]),
    ...(['activation', 'permissions'] as const).flatMap((field): [string, unknown, string?][] => [
      [`duplicate ${field}`, declared({ [field]: ['same', 'same'] }), `${field}[1]`],
      [`inherited ${field} entries`, declared({ [field]: inherited() })],
    ]),
  ])('rejects %s with the manifest code', (_label, input, message = '') => {
    expect(() => defineManifest(input as never)).toThrow(
      expect.objectContaining({
        code: 'MANIFEST_INVALID',
        message: expect.stringContaining(message),
      }),
    );
  });

  it('captures and freezes every declared collection', () => {
    const input = {
      name: 'capture',
      version: '1.0.0',
      activation: ['open'],
      permissions: ['read'],
      dependencies: { dependency: '^1.0.0' },
    };
    const manifest = defineManifest(input);
    input.activation.push('later');
    input.permissions[0] = 'write';
    input.dependencies.dependency = '*';
    expect(manifest).toEqual({
      name: 'capture',
      version: '1.0.0',
      apiVersion: '*',
      activation: ['open'],
      permissions: ['read'],
      dependencies: { dependency: '^1.0.0' },
    });
    expect(Object.isFrozen(manifest)).toBe(true);
    expect(Object.isFrozen(manifest.activation)).toBe(true);
    expect(Object.isFrozen(manifest.dependencies)).toBe(true);
    expect(defineManifest({ name: 'defaults', version: '1.0.0' }).activation).toEqual(['startup']);
  });

  it('validates a frozen foreign declaration on each submission', () => {
    let version = '1.0.0';
    const input = Object.freeze({
      name: 'foreign',
      get version() {
        return version;
      },
    });
    expect(defineManifest(input).version).toBe('1.0.0');
    version = 'invalid';
    expect(() => defineManifest(input)).toThrow(
      expect.objectContaining({ code: 'MANIFEST_INVALID' }),
    );
  });

  it('rejects a Platform without a concrete API version or an encodable identity', () => {
    const options = (id: string, apiVersion: string) => ({
      id,
      host: createHost(),
      apiVersion,
      load: memoryLoader([]),
    });
    for (const version of NON_CONCRETE_VERSIONS)
      expect(() => createPlatform(options('version', version))).toThrow('semantic version');
    expect(() => createPlatform(options(UNENCODABLE, '1.0.0'))).toThrow(TypeError);
  });

  it('preserves the cause when a declared permission cannot be read', () => {
    const cause = Object.defineProperty(new Error('permission unavailable'), 'message', {
      get() {
        throw new Error('cannot format the original failure');
      },
    });
    const permissions = Object.defineProperty(['read'], 0, {
      get() {
        throw cause;
      },
    });
    expect(() => defineManifest({ name: 'reader', version: '1.0.0', permissions })).toThrow(
      expect.objectContaining({ code: 'MANIFEST_INVALID', cause }),
    );
  });

  it('preserves prototype-named dependency edges from discovery through activation', async () => {
    const dependencies = { ['__proto__']: '^1.0.0', constructor: '*', toString: '*' };
    const input = { name: 'consumer', version: '1.0.0', dependencies };
    const manifest = defineManifest(input);
    expect(Object.keys(manifest.dependencies)).toEqual(Object.keys(dependencies));
    expect(Object.getPrototypeOf(manifest.dependencies)).toBeNull();
    expect(() => defineManifest({ ...input, dependencies: { ['__proto__']: 'broken' } })).toThrow(
      expect.objectContaining({ code: 'MANIFEST_INVALID' }),
    );

    const modules = new Map(
      ['consumer', ...Object.keys(dependencies)].map((name) => [name, emptyPlugin(name)]),
    );
    const { platform, host } = fixture(modules);
    const artifact = platform.catalog.add({ reference: 'consumer', revision: 'r1', manifest });
    expect(artifact.origin.manifest).toBe(manifest);
    const [root] = await platform.select([artifact]);
    expect(
      platform.preview([root]).blockers.map((blocker) => blocker.dependencyPath.at(-1)),
    ).toEqual(Object.keys(dependencies));
    for (const name of Object.keys(dependencies)) await select(platform, name, name);
    await platform.activate([root]);
    expect(root.snapshot?.activeOrigin?.manifest).toBe(manifest);
    expect(host.installation(root.id)?.origin).toBe(root.snapshot?.activeOrigin);
    await platform[Symbol.asyncDispose]();
  });

  it('validates the captured name once and reports a field-specific TypeError', () => {
    const get = vi.fn<() => number>(() => 42);
    const invalid = Object.defineProperty({ version: '1.0.0' }, 'name', { enumerable: true, get });
    expect(() => defineManifest(invalid as never)).toThrow(
      expect.objectContaining({
        code: 'MANIFEST_INVALID',
        cause: expect.any(TypeError),
        message: expect.stringContaining('Manifest name'),
      }),
    );
    expect(get).toHaveBeenCalledOnce();
  });

  it.each(['permissions', 'activation'])('identifies the invalid %s element', (field) => {
    expect(() => defineManifest(declared({ [field]: ['a', ' b'] }))).toThrow(
      expect.objectContaining({
        code: 'MANIFEST_INVALID',
        message: expect.stringContaining(`${field}[1]`),
      }),
    );
  });
});

describe('loaders and permission policy', () => {
  it('copies the memoryLoader collection and rejects unknown references', () => {
    const first = definePlugin({ name: 'first', setup() {} });
    const declarations = new Map([['one', first]]);
    const load = memoryLoader(declarations);
    declarations.set('one', definePlugin({ name: 'other', setup() {} }));
    const signal = createCancellation().signal;
    expect(load('one', signal)).toBe(first);
    expect(() => load('missing', signal)).toThrow('Unknown Plugin');
    for (const invalid of [{}, null, undefined])
      expect(() => memoryLoader(invalid as never)).toThrow(TypeError);
  });

  it('rejects asynchronous Plugin entries before constructing the loader', () => {
    const source = {
      async [Symbol.iterator]() {
        throw new Error('entries unavailable');
      },
    };
    expect(() => memoryLoader(source as never)).toThrow(TypeError);
  });

  it("preserves a grant iterator's own failure without trying to close it again", () => {
    const failure = new Error('grant failed');
    const close = vi.fn<() => never>(() => {
      throw new Error('already closed');
    });
    const grants = Object.assign(['read'].values(), { return: close });
    const next = grants.next.bind(grants);
    grants.next = () => {
      const step = next();
      if (step.done) throw failure;
      return step;
    };
    expect(() => allowPermissions(grants)).toThrow(failure);
    expect(close).not.toHaveBeenCalled();
  });

  it('imports trusted ESM and honors cancellation before evaluating', async () => {
    const load = importPlugin;
    const source = 'data:text/javascript,export default 42';
    expect(await load(source, createCancellation().signal)).toBe(42);
    const controller = createCancellation();
    controller.abort();
    await expect(load(source, controller.signal)).rejects.toBe(controller.signal.reason);
  });

  it('projects permission fields into Registration diagnostics', async () => {
    const { platform } = fixture();
    const registration = await select(platform, 'reader', 'reader', { permissions: ['disk:read'] });
    await expect(platform.activate([registration])).rejects.toBeInstanceOf(PermissionDeniedError);
    expect(registration.snapshot?.error?.fields).toEqual({
      manifestName: 'reader',
      denied: ['disk:read'],
    });
    await platform[Symbol.asyncDispose]();
  });

  it('captures grants and exposes owned denied-permission data', () => {
    const grants = ['read'];
    const policy = allowPermissions(grants);
    grants.push('write');
    const manifest = defineManifest({
      name: 'permission',
      version: '1.0.0',
      permissions: ['read', 'write'],
    });
    expect(() =>
      policy(
        {
          origin: { kind: 'artifact', platformId: 'policy', revision: 'r1', manifest },
          operation: 'load',
        },
        createCancellation().signal,
      ),
    ).toThrow(
      expect.objectContaining({
        code: 'PERMISSION_DENIED',
        fields: { manifestName: 'permission', denied: ['write'] },
      }),
    );
    const denied = ['read'];
    const error = new PermissionDeniedError('permission', denied);
    denied.push('write');
    expect(RecordedFailure.capture(error).fields).toEqual(error.fields);
    expect(error.fields.denied).toEqual(['read']);
    expect(Object.isFrozen(error.fields.denied)).toBe(true);
  });

  it.each([null, 'read', [''], [' read'], [4]])(
    'rejects malformed permission grants %j',
    (value) => {
      expect(() => allowPermissions(value as never)).toThrow(TypeError);
    },
  );

  it('validates public permission failures and cancellation', () => {
    expect(() => new PermissionDeniedError('', [])).toThrow(TypeError);
    expect(() => new PermissionDeniedError('valid', null as never)).toThrow(TypeError);
    expect(() => new PermissionDeniedError('valid', [' bad'])).toThrow(TypeError);
    const controller = createCancellation();
    controller.abort();
    expect(() =>
      allowPermissions()(
        {
          origin: {
            kind: 'artifact',
            platformId: 'policy',
            revision: '1',
            manifest: defineManifest({ name: 'permission', version: '1.0.0' }),
          },
          operation: 'load',
        },
        controller.signal,
      ),
    ).toThrow(controller.signal.reason);
  });
});
