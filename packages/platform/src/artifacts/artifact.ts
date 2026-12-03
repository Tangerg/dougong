import { captureConfiguration, type ConfigurationValue } from "dougong";
import { capturePlainRecord, isTrimmedText, recordFields } from "dougong/advanced";
import { satisfies } from "semver";
import { PlatformError } from "../errors/platform-error.js";
import { apiIncompatibleCode, manifestInvalidCode } from "../errors/error-codes.js";
import { captureManifest, sameManifest, type Manifest, type ManifestInput } from "./manifest.js";

export interface ArtifactInput<Reference> {
  readonly revision: string;
  readonly manifest: ManifestInput;
  readonly reference: Reference;
  readonly configuration?: unknown;
}

declare const artifactBrand: unique symbol;

export interface Artifact<Reference> {
  readonly [artifactBrand]: true;
  readonly origin: ArtifactOrigin;
  readonly reference: Reference;
  readonly configuration: ConfigurationValue | undefined;
}

export interface ArtifactOrigin extends Readonly<Record<string, ConfigurationValue>> {
  readonly kind: "artifact";
  readonly platformId: string;
  readonly revision: string;
  readonly manifest: Manifest;
}

export function matchesArtifact(committed: ArtifactOrigin | undefined, selected: ArtifactOrigin) {
  return (
    committed === selected ||
    (committed?.platformId === selected.platformId &&
      committed.revision === selected.revision &&
      sameManifest(committed.manifest, selected.manifest))
  );
}

const originProjections = new WeakMap<object, ArtifactOrigin>();

const artifactFields = recordFields<ArtifactInput<unknown>>()(
  "revision",
  "manifest",
  "reference",
  "configuration",
);

export function captureArtifact<Reference>(
  platformId: string,
  apiVersion: string,
  input: ArtifactInput<Reference>,
): Artifact<Reference> {
  const declaration = capturePlainRecord(input, "Artifact declaration", {
    fields: artifactFields,
  });
  const revision = declaration.revision;
  if (!isTrimmedText(revision))
    throw new TypeError("Artifact revision must be a non-empty trimmed string");
  if (!Object.hasOwn(declaration, "reference")) {
    throw new TypeError("Artifact declaration must define reference");
  }
  const manifest = captureManifest(declaration.manifest);
  assertCompatibleManifest(apiVersion, manifest);
  return Object.freeze({
    origin: artifactOrigin(platformId, revision, manifest),
    reference: declaration.reference,
    configuration: captureConfiguration(declaration.configuration),
  } satisfies Omit<Artifact<Reference>, typeof artifactBrand>) as Artifact<Reference>;
}

export function assertCompatibleManifest(apiVersion: string, manifest: Manifest) {
  if (!satisfies(apiVersion, manifest.apiVersion)) {
    throw new PlatformError(
      apiIncompatibleCode,
      `Artifact '${manifest.name}' requires API ${manifest.apiVersion}, Platform provides ${apiVersion}`,
    );
  }
}

function artifactOrigin(platformId: string, revision: string, manifest: Manifest): ArtifactOrigin {
  const origin = captureConfiguration({
    kind: "artifact",
    platformId,
    revision,
    manifest,
  } satisfies ArtifactOrigin) as ArtifactOrigin;
  originProjections.set(origin, origin);
  return origin;
}

export function readArtifactOrigin(
  value: Readonly<Record<string, ConfigurationValue>> | undefined,
  platformId: string,
  name: string,
): ArtifactOrigin | undefined {
  if (value?.kind !== "artifact" || value.platformId !== platformId) return undefined;
  if (!isTrimmedText(value.revision) || !value.manifest || typeof value.manifest !== "object")
    return undefined;
  const existing = originProjections.get(value);
  if (existing) return existing.manifest.name === name ? existing : undefined;
  try {
    const manifest = captureManifest(value.manifest);
    if (manifest.name !== name) return undefined;
    const origin = artifactOrigin(platformId, value.revision, manifest);
    originProjections.set(value, origin);
    return origin;
  } catch (error) {
    // An origin whose manifest no longer validates is not this Registration's Artifact.
    if (error instanceof PlatformError && error.code === manifestInvalidCode) return undefined;
    throw error;
  }
}
