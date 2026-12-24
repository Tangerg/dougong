import satisfies from 'semver/functions/satisfies.js';
import valid from 'semver/functions/valid.js';
import validRange from 'semver/ranges/valid.js';
import { DougongError } from 'dougong';

/** Its ranges contain prereleases too: `1.1.0-beta.1` is in `^1.0.0`, and `2.0.0-beta.1` is not. */
export type Manifest = {
  readonly name: string;
  readonly version: string;
  /** The versions of the application's API that the Plugin works with. All of them if omitted. */
  readonly apiVersion: string;
  /** The events that install it. Only `startup` if omitted. */
  readonly activation: readonly string[];
  readonly permissions: readonly string[];
  /** The names of the Plugins that are installed with it, and the version ranges it works with. */
  readonly dependencies: Readonly<Record<string, string>>;
};

export type ManifestInput = Pick<Manifest, 'name' | 'version'> & Partial<Manifest>;

/** Checks a manifest and returns a frozen copy that contains every field. */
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
    !isRangeMap(dependencies) && 'dependencies must map names to version ranges',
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

export function isInRange(version: string, range: string) {
  return satisfies(version, range, { includePrerelease: true });
}

function isRange(value: unknown) {
  return typeof value === 'string' && validRange(value) !== null;
}

function isRangeMap(value: unknown) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  return Object.values(value).every(isRange);
}

function isTextList(value: unknown) {
  return Array.isArray(value) && [...value].every((item) => typeof item === 'string');
}
