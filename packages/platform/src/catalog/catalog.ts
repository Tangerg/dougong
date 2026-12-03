import { captureArtifact, type Artifact, type ArtifactInput } from "../artifacts/artifact.js";
import { PlatformError } from "../errors/platform-error.js";
import { artifactDuplicateCode, artifactUnavailableCode } from "../errors/error-codes.js";

export interface Catalog<Reference> {
  readonly add: (input: ArtifactInput<Reference>) => Artifact<Reference>;
  readonly get: (name: string, revision: string) => Artifact<Reference> | undefined;
  readonly list: () => ReadonlyArray<Artifact<Reference>>;
  readonly remove: (artifact: Artifact<Reference>) => void;
}

export class ArtifactCatalog<Reference> {
  readonly #platformId: string;
  readonly #apiVersion: string;
  readonly #artifacts = new Map<string, Map<string, Artifact<Reference> | undefined>>();
  readonly #owned = new WeakSet<Artifact<Reference>>();
  readonly #requireActive: () => void;
  readonly facade = Object.freeze<Catalog<Reference>>({
    add: (input) => {
      this.#requireActive();
      const artifact = captureArtifact(this.#platformId, this.#apiVersion, input);
      // Capturing application data can synchronously start disposal.
      this.#requireActive();
      const name = artifact.origin.manifest.name;
      const revisions =
        this.#artifacts.get(name) ?? new Map<string, Artifact<Reference> | undefined>();
      if (revisions.has(artifact.origin.revision)) {
        throw new PlatformError(
          artifactDuplicateCode,
          `Artifact '${name}' revision '${artifact.origin.revision}' already exists`,
        );
      }
      revisions.set(artifact.origin.revision, artifact);
      this.#artifacts.set(name, revisions);
      this.#owned.add(artifact);
      return artifact;
    },
    get: (name, revision) => this.#artifacts.get(name)?.get(revision),
    list: () => {
      const available: Artifact<Reference>[] = [];
      for (const revisions of this.#artifacts.values())
        for (const artifact of revisions.values()) if (artifact) available.push(artifact);
      return Object.freeze(available);
    },
    remove: (artifact) => {
      this.#requireActive();
      this.assertAvailable(artifact);
      // A removed revision stays reserved without retaining its module reference or configuration.
      this.#artifacts.get(artifact.origin.manifest.name)!.set(artifact.origin.revision, undefined);
    },
  });

  constructor(platformId: string, apiVersion: string, requireActive: () => void) {
    this.#platformId = platformId;
    this.#requireActive = requireActive;
    this.#apiVersion = apiVersion;
    Object.freeze(this);
  }

  assertAvailable(artifact: Artifact<Reference>) {
    if (
      !this.#owned.has(artifact) ||
      this.facade.get(artifact.origin.manifest.name, artifact.origin.revision) !== artifact
    ) {
      throw new PlatformError(artifactUnavailableCode, "Artifact is not available in this Catalog");
    }
  }

  clear() {
    this.#artifacts.clear();
  }
}
