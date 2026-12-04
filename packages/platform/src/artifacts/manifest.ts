import { valid, validRange } from "semver";
import { z } from "zod";
import { captureConfiguration, type ReadonlyConfiguration } from "dougong";
import { captureDataArray, capturePlainRecord, isTrimmedText } from "dougong/advanced";
import { PlatformError } from "../errors/platform-error.js";
import { manifestInvalidCode } from "../errors/error-codes.js";

// Both components of an Installation ID are URI encoded; malformed UTF-16 cannot identify a Registration.
export function isRegistrationIdPart(value: unknown): value is string {
  return isTrimmedText(value) && value.isWellFormed();
}

export const startupActivationEvent = "startup";

const identifier = z
  .string()
  .refine(isTrimmedText, { error: "must be a non-empty string without surrounding whitespace" });

const registrationName = z
  .string()
  .refine(isRegistrationIdPart, { error: "must be a non-empty trimmed Unicode identifier" });

const versionRange = identifier.refine((range) => validRange(range) !== null, {
  error: "must be a valid semantic version range",
});

const uniqueIdentifiers = z.array(identifier).superRefine((values, context) => {
  const seen = new Set<string>();
  for (const [index, value] of values.entries()) {
    if (seen.has(value)) {
      context.addIssue({
        code: "custom",
        path: [index],
        message: `duplicate identifier '${value}'`,
      });
      return;
    }
    seen.add(value);
  }
});

function manifestIdentifiers(label: string) {
  return z.preprocess(
    (values: readonly string[]) => captureDataArray(values, label),
    uniqueIdentifiers,
  );
}

// A Map validates arbitrary Registration names without stripping Object prototype keys.
const dependencyRanges = z
  .preprocess(
    (dependencies: Readonly<Record<string, string>>) =>
      new Map(Object.entries(capturePlainRecord(dependencies, "Manifest dependencies"))),
    z.map(registrationName, versionRange),
  )
  .transform((dependencies) => Object.fromEntries(dependencies));

// Manifest policy must run before import so denied code cannot execute during admission.
const manifestSchema = z.strictObject({
  name: registrationName,
  version: identifier.refine(isConcreteVersion, { error: "must be a valid semantic version" }),
  apiVersion: versionRange.default("*"),
  activation: manifestIdentifiers("Manifest activation").default([startupActivationEvent]),
  permissions: manifestIdentifiers("Manifest permissions").default([]),
  dependencies: dependencyRanges.default({}),
});

export type Manifest = ReadonlyConfiguration<z.output<typeof manifestSchema>>;
export type ManifestInput = ReadonlyConfiguration<z.input<typeof manifestSchema>>;

// Only validated Core data enters this table. Its comparison key is needed for imported origins.
const capturedManifests = new WeakMap<object, { key?: string }>();

function manifestKey(manifest: Manifest): string {
  const captured = capturedManifests.get(manifest)!;
  if (captured.key !== undefined) return captured.key;
  // Permissions and activation events express membership; dependency keys express named ranges.
  const key = JSON.stringify({
    ...manifest,
    permissions: [...manifest.permissions].sort(),
    activation: [...manifest.activation].sort(),
    dependencies: Object.keys(manifest.dependencies)
      .sort()
      .map((name) => [name, manifest.dependencies[name]]),
  });
  captured.key = key;
  return key;
}

export function sameManifest(left: Manifest, right: Manifest) {
  return left === right || manifestKey(left) === manifestKey(right);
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
  let manifest: z.output<typeof manifestSchema>;
  try {
    manifest = manifestSchema.parse(capturePlainRecord(input, "Manifest declaration"));
  } catch (cause) {
    const message =
      cause instanceof z.ZodError
        ? z.prettifyError(cause)
        : cause instanceof Error
          ? cause.message
          : "Could not read Manifest declaration";
    throw new PlatformError(manifestInvalidCode, message, { cause });
  }
  const captured = captureConfiguration(manifest) as Manifest;
  capturedManifests.set(captured, {});
  return captured;
}
