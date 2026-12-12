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
  // The address index also reserves withdrawn revisions. Only live handles authorize selection.
  readonly #revisions = new Map<string, Map<string, Artifact<Reference> | undefined>>();
  readonly #available = new Set<Artifact<Reference>>();
  #listed: ReadonlyArray<Artifact<Reference>> | undefined;
  readonly #requireActive: () => void;
  readonly facade = Object.freeze<Catalog<Reference>>({
    add: (input) => {
      this.#requireActive();
      const artifact = captureArtifact(this.#platformId, this.#apiVersion, input);
      // Capturing application data can synchronously start disposal.
      this.#requireActive();
      const name = artifact.origin.manifest.name;
      const revisions =
        this.#revisions.get(name) ?? new Map<string, Artifact<Reference> | undefined>();
      if (revisions.has(artifact.origin.revision)) {
        throw new PlatformError(
          artifactDuplicateCode,
          `Artifact '${name}' revision '${artifact.origin.revision}' already exists`,
        );
      }
      revisions.set(artifact.origin.revision, artifact);
      this.#revisions.set(name, revisions);
      this.#available.add(artifact);
      this.#listed = undefined;
      return artifact;
    },
    get: (name, revision) => this.#revisions.get(name)?.get(revision),
    list: () => (this.#listed ??= Object.freeze([...this.#available])),
    remove: (artifact) => {
      this.#requireActive();
      this.assertAvailable(artifact);
      // A removed revision stays reserved without retaining its module reference or configuration.
      this.#revisions.get(artifact.origin.manifest.name)!.set(artifact.origin.revision, undefined);
      this.#available.delete(artifact);
      this.#listed = undefined;
    },
  });

  constructor(platformId: string, apiVersion: string, requireActive: () => void) {
    this.#platformId = platformId;
    this.#requireActive = requireActive;
    this.#apiVersion = apiVersion;
    Object.freeze(this);
  }

  assertAvailable(artifact: Artifact<Reference>) {
    if (!this.#available.has(artifact)) {
      throw new PlatformError(artifactUnavailableCode, "Artifact is not available in this Catalog");
    }
  }

  clear() {
    this.#revisions.clear();
    if (!this.#available.size) return;
    this.#available.clear();
    this.#listed = undefined;
  }
}
