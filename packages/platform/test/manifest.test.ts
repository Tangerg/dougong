import SemVer from 'semver/classes/semver.js';
import { expect, it } from 'vitest';
import { defineManifest, type ManifestInput } from '@dougongjs/platform';
import { readableOnce } from '../../../shared/test-support/fields';

it('fills in what a manifest leaves out', () => {
  expect(defineManifest({ name: 'markdown', version: '1.2.3' })).toEqual({
    name: 'markdown',
    version: '1.2.3',
    apiVersion: '*',
    activation: ['startup'],
    permissions: [],
    dependencies: {},
  });
});

it('keeps only what a manifest consists of, and reads it only once', () => {
  const manifest = {
    name: '@scope/markdown',
    version: '1.0.0-beta.1',
    apiVersion: '^2.0.0',
    activation: ['ready'],
    permissions: ['files:read'],
    dependencies: { parser: '~1.4.0' },
  };
  const file = readableOnce({
    ...manifest,
    activation: readableOnce(manifest.activation),
    permissions: readableOnce(manifest.permissions),
    dependencies: readableOnce(manifest.dependencies),
    author: 'someone',
  });
  expect(defineManifest(file)).toEqual(manifest);
});

it('stays what it is, whatever happens to the lists it was made from', () => {
  const activation = ['startup'];
  const permissions = ['files:read'];
  const dependencies: Record<string, string> = { parser: '^1.0.0' };
  const input = { name: 'markdown', version: '1.0.0', activation, permissions, dependencies };
  const manifest = defineManifest(input);
  const expected = structuredClone(manifest);
  activation.pop();
  permissions.push('network');
  delete dependencies['parser'];
  expect(manifest).toEqual(expected);
  const shared = [manifest, manifest.activation, manifest.permissions, manifest.dependencies];
  expect(shared.filter((value) => !Object.isFrozen(value))).toEqual([]);
});

it('names everything that is wrong', () => {
  const file = {
    name: '',
    version: '1.0',
    apiVersion: 'latest',
    activation: 'startup',
    permissions: [1],
    dependencies: { parser: 'newest' },
  };
  expect(() => defineManifest(file as unknown as ManifestInput)).toThrow(
    expect.objectContaining({
      code: 'MANIFEST_INVALID',
      message: expect.stringMatching(
        /name .*version .*apiVersion .*activation .*permissions .*dep/,
      ),
    }),
  );
  const numbered = { name: 42, version: '1.0.0' };
  expect(() => defineManifest(numbered as unknown as ManifestInput)).toThrow('name must be');
  const parsed = { name: 'markdown', version: new SemVer('1.0.0') };
  expect(() => defineManifest(parsed as unknown as ManifestInput)).toThrow('version must be');
  const withGap = {
    name: 'markdown',
    version: '1.0.0',
    activation: Object.assign([], { length: 1 }),
  };
  expect(() => defineManifest(withGap)).toThrow('activation must be');
  for (const dependencies of [null, true, ['^1.0.0'], new Map([['parser', '^1.0.0']])]) {
    const unmapped = { name: 'markdown', version: '1.0.0', dependencies };
    expect(() => defineManifest(unmapped as unknown as ManifestInput)).toThrow('dependencies must');
  }
});
