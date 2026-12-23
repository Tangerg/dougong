import valid from 'semver/functions/valid.js';
import validRange from 'semver/ranges/valid.js';
import { DougongError } from 'dougong';

// Describes a Plugin before its module is loaded. It is data, usually a JSON file next to the module.
export interface Manifest {
  readonly name: string;
  readonly version: string;
  // The versions of the application's API that the Plugin works with.
  readonly apiVersion: string;
  // The events that install it.
  readonly activation: readonly string[];
  readonly permissions: readonly string[];
  // The names of the Plugins that have to be installed with it, and their versions.
  readonly dependencies: Readonly<Record<string, string>>;
}

export type ManifestInput = Pick<Manifest, 'name' | 'version'> & Partial<Manifest>;

// Checks a manifest and fills in what it leaves out. The result stays what it is, whatever happens to
// the lists it was made from.
export function defineManifest({
  name,
  version,
  apiVersion = '*',
  activation = ['startup'],
  permissions = [],
  dependencies = {},
}: ManifestInput): Manifest {
  const problems = [
    (typeof name !== 'string' || !name) && 'name must be a non-empty string',
    !valid(version) && 'version must be a semantic version',
    !isRange(apiVersion) && 'apiVersion must be a version range',
    !isTextList(activation) && 'activation must be a list of strings',
    !isTextList(permissions) && 'permissions must be a list of strings',
    !Object.values(dependencies).every(isRange) && 'dependencies must map names to version ranges',
  ].filter((problem) => problem !== false);
  if (problems.length)
    throw new DougongError(
      'MANIFEST_INVALID',
      `The manifest of '${name}' is invalid: ${problems.join('; ')}`,
    );
  return Object.freeze({
    name,
    version,
    apiVersion,
    activation: Object.freeze([...activation]),
    permissions: Object.freeze([...permissions]),
    dependencies: Object.freeze({ ...dependencies }),
  });
}

function isRange(value: unknown) {
  return typeof value === 'string' && validRange(value) !== null;
}

function isTextList(value: unknown) {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}
