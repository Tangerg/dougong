import satisfies from "semver/functions/satisfies.js";
import valid from "semver/functions/valid.js";
import validRange from "semver/ranges/valid.js";
import { captureConfiguration } from "dougong";
import {
  captureDataArray,
  capturePlainRecord,
  isTrimmedText,
  recordFields,
} from "dougong/advanced";
import { PlatformError } from "../errors/platform-error.js";
import { apiIncompatibleCode, manifestInvalidCode } from "../errors/error-codes.js";

// Both components of an Installation ID are URI encoded; malformed UTF-16 cannot identify a Registration.
export function isRegistrationIdPart(value: unknown): value is string {
  return isTrimmedText(value) && value.isWellFormed();
}

export const startupActivationEvent = "startup";

export type ManifestInput = {
  readonly name: string;
  readonly version: string;
  readonly apiVersion?: string;
  readonly activation?: readonly string[];
  readonly permissions?: readonly string[];
  readonly dependencies?: Readonly<Record<string, string>>;
};

export type Manifest = Required<ManifestInput>;

const manifestFields = recordFields<ManifestInput>()(
  "name",
  "version",
  "apiVersion",
  "activation",
  "permissions",
  "dependencies",
);

function readDeclaration(input: unknown) {
  try {
    const {
      name,
      version,
      apiVersion = "*",
      activation = [startupActivationEvent],
      permissions = [],
      dependencies = {},
    } = capturePlainRecord(input, "Manifest declaration", { fields: manifestFields });
    return {
      name,
      version,
      apiVersion,
      activation: captureDataArray(activation, "Manifest activation"),
      permissions: captureDataArray(permissions, "Manifest permissions"),
      dependencies: capturePlainRecord(dependencies, "Manifest dependencies"),
    };
  } catch (cause) {
    throw new PlatformError(manifestInvalidCode, "Could not read Manifest declaration", { cause });
  }
}

function invalid(message: string): never {
  throw new PlatformError(manifestInvalidCode, message, { cause: new TypeError(message) });
}

function checkIdentifiers(
  values: readonly unknown[],
  field: string,
): asserts values is readonly string[] {
  const seen = new Set<string>();
  for (const [index, value] of values.entries()) {
    if (!isTrimmedText(value))
      invalid(`Manifest ${field}[${index}] must be a non-empty trimmed string`);
    if (seen.has(value)) invalid(`Manifest ${field}[${index}] duplicates '${value}'`);
    seen.add(value);
  }
}

class VersionRange {
  readonly text: string;
  #matchingVersion: string | undefined;

  constructor(value: unknown, field: string) {
    if (!isTrimmedText(value) || validRange(value) === null)
      invalid(`Manifest ${field} must be a valid semantic version range`);
    this.text = value;
  }

  // A range is immutable. Keep one successful match without retaining providers or parse trees.
  accepts(version: string) {
    if (version === this.#matchingVersion) return true;
    if (!satisfies(version, this.text)) return false;
    this.#matchingVersion = version;
    return true;
  }
}

function captureDependencies(values: Readonly<Record<string, unknown>>) {
  const dependencies: Record<string, string> = Object.create(null);
  const ranges = Object.entries(values).map(([name, value]) => {
    if (!isRegistrationIdPart(name))
      invalid("Manifest dependency must have a trimmed Unicode name");
    const range = new VersionRange(value, `dependencies[${JSON.stringify(name)}]`);
    dependencies[name] = range.text;
    return { name, range };
  });
  return { dependencies, ranges };
}

interface ManifestRules {
  readonly api: VersionRange;
  readonly dependencies: readonly { readonly name: string; readonly range: VersionRange }[];
  dependencyKey?: string;
  membership?: string;
}

const capturedManifests = new WeakMap<object, ManifestRules>();

export function manifestDependencies(manifest: Manifest) {
  return capturedManifests.get(manifest)!.dependencies;
}

export function assertCompatibleManifest(apiVersion: string, manifest: Manifest) {
  if (!capturedManifests.get(manifest)!.api.accepts(apiVersion)) {
    throw new PlatformError(
      apiIncompatibleCode,
      `Artifact '${manifest.name}' requires API ${manifest.apiVersion}, Platform provides ${apiVersion}`,
    );
  }
}

// Compare by name without changing the declaration order used for traversal and errors.
function dependencyKey(manifest: Manifest) {
  const captured = capturedManifests.get(manifest)!;
  return (captured.dependencyKey ??= JSON.stringify(
    Object.keys(manifest.dependencies)
      .sort()
      .map((name) => [name, manifest.dependencies[name]]),
  ));
}

export function sameDependencyInputs(left: Manifest, right: Manifest) {
  return (
    left === right ||
    (left.name === right.name &&
      left.version === right.version &&
      dependencyKey(left) === dependencyKey(right))
  );
}

// Permissions and activation events are duplicate-free sets at capture.
function membershipKey(manifest: Manifest) {
  const captured = capturedManifests.get(manifest)!;
  return (captured.membership ??= JSON.stringify([
    [...manifest.permissions].sort(),
    [...manifest.activation].sort(),
  ]));
}

export function sameManifest(left: Manifest, right: Manifest) {
  return (
    left === right ||
    (sameDependencyInputs(left, right) &&
      left.apiVersion === right.apiVersion &&
      membershipKey(left) === membershipKey(right))
  );
}

// semver's valid() trims its input, so a concrete version must already be trimmed text.
export function isConcreteVersion(value: unknown): value is string {
  return isTrimmedText(value) && valid(value) !== null;
}

export function defineManifest(input: ManifestInput): Manifest {
  return captureManifest(input);
}

// Persisted origins arrive as data, not authored input, so every invalid manifest fails with one code.
export function captureManifest(input: unknown): Manifest {
  if (input !== null && typeof input === "object" && capturedManifests.has(input))
    return input as Manifest;
  const {
    name,
    version,
    apiVersion,
    activation,
    permissions,
    dependencies: values,
  } = readDeclaration(input);
  if (!isRegistrationIdPart(name))
    invalid("Manifest name must be a non-empty trimmed Unicode string");
  if (!isConcreteVersion(version)) invalid("Manifest version must be a valid semantic version");
  const api = new VersionRange(apiVersion, "apiVersion");
  checkIdentifiers(activation, "activation");
  checkIdentifiers(permissions, "permissions");
  const { dependencies, ranges } = captureDependencies(values);
  const captured = captureConfiguration({
    name,
    version,
    apiVersion: api.text,
    activation,
    permissions,
    dependencies,
  } satisfies Manifest) as Manifest;
  capturedManifests.set(captured, { api, dependencies: ranges });
  return captured;
}
