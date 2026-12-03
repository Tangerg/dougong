import { ReadonlyMapSnapshot } from "dougong/advanced";
import { captureArtifact, type Artifact, type ArtifactInput } from "../artifacts/artifact.js";
import { PlatformError } from "../errors/platform-error.js";
import {
  artifactDuplicateCode,
  artifactUnavailableCode,
  platformUnavailableCode,
} from "../errors/error-codes.js";

export interface Catalog<Reference> {
  readonly add: (input: ArtifactInput<Reference>) => Artifact<Reference>;
  readonly get: (name: string, revision: string) => Artifact<Reference> | undefined;
  readonly list: () => ReadonlyMap<string, ReadonlyMap<string, Artifact<Reference>>>;
  readonly remove: (artifact: Artifact<Reference>) => void;
}

export class ArtifactCatalog<Reference> {
  readonly #apiVersion: string;
  readonly #artifacts = new Map<string, Map<string, Artifact<Reference> | undefined>>();
  readonly #owned = new WeakSet<Artifact<Reference>>();
  #active = true;
  readonly facade = Object.freeze<Catalog<Reference>>({
    add: (input) => {
      this.#assertActive();
      const artifact = captureArtifact(this.#apiVersion, input);
      const name = artifact.manifest.name;
      const revisions =
        this.#artifacts.get(name) ?? new Map<string, Artifact<Reference> | undefined>();
      if (revisions.has(artifact.revision)) {
        throw new PlatformError(
          artifactDuplicateCode,
          `Artifact '${name}' revision '${artifact.revision}' already exists`,
        );
      }
      revisions.set(artifact.revision, artifact);
      this.#artifacts.set(name, revisions);
      this.#owned.add(artifact);
      return artifact;
    },
    get: (name, revision) => this.#artifacts.get(name)?.get(revision),
    list: () =>
      new ReadonlyMapSnapshot(
        [...this.#artifacts].flatMap(([name, revisions]) => {
          const available = [...revisions].flatMap(([revision, artifact]) =>
            artifact ? [[revision, artifact] as const] : [],
          );
          return available.length ? [[name, new ReadonlyMapSnapshot(available)] as const] : [];
        }),
      ),
    remove: (artifact) => {
      this.assertAvailable(artifact);
      // A removed revision stays reserved without retaining its module reference or configuration.
      this.#artifacts.get(artifact.manifest.name)!.set(artifact.revision, undefined);
    },
  });

  constructor(apiVersion: string) {
    this.#apiVersion = apiVersion;
    Object.freeze(this);
  }

  assertAvailable(artifact: Artifact<Reference>) {
    this.#assertActive();
    if (
      !this.#owned.has(artifact) ||
      this.facade.get(artifact.manifest.name, artifact.revision) !== artifact
    ) {
      throw new PlatformError(artifactUnavailableCode, "Artifact is not available in this Catalog");
    }
  }

  close() {
    this.#active = false;
    this.#artifacts.clear();
  }

  #assertActive() {
    if (!this.#active) throw new PlatformError(platformUnavailableCode, "Catalog is closed");
  }
}
