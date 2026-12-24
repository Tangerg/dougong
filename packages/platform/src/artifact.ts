import { DougongError } from 'dougong';
import type { Manifest, ManifestInput } from './manifest.js';

export interface Artifact<Reference = unknown> {
  /** Tells the builds of a name apart. It has to change with the content, as a hash does. */
  readonly revision: string;
  readonly manifest: Manifest;
  /** What the loader needs to find the module, for example its URL. */
  readonly reference: Reference;
}

export type ArtifactInput<Reference> = Omit<Artifact<Reference>, 'manifest'> & {
  readonly manifest: ManifestInput;
};

/** The origin of the Installations that a Platform makes. */
export type ArtifactOrigin = {
  readonly revision: string;
  readonly manifest: Manifest;
};

export function isArtifactOrigin(origin: unknown): origin is ArtifactOrigin {
  const { revision, manifest } = (origin ?? {}) as Partial<ArtifactOrigin>;
  const { name, version, dependencies } = (manifest ?? {}) as Partial<Manifest>;
  return (
    typeof revision === 'string'
    && typeof name === 'string'
    && typeof version === 'string'
    && typeof dependencies === 'object'
    && dependencies !== null
  );
}

/** Returns the declaration of the Plugin, or a Promise of it. */
export type Loader<Reference> = (reference: Reference) => unknown;

/**
 * Throws or rejects to refuse an Artifact, and returns nothing: a verdict such as `false` would be
 * ignored. Nothing restricts the code of an Artifact once it is loaded.
 */
export type Authorizer<Reference> = (artifact: Artifact<Reference>) => void | PromiseLike<void>;

/** Returns the default export of an ES module. */
export async function importPlugin(url: string): Promise<unknown> {
  const module = await import(/* @vite-ignore */ url);
  return module.default;
}

export function allowPermissions(...allowed: readonly string[]): Authorizer<unknown> {
  return ({ manifest: { name, permissions } }) => {
    const denied = permissions.filter((permission) => !allowed.includes(permission));
    if (denied.length)
      throw new DougongError(
        'PERMISSION_DENIED',
        `'${name}' needs permissions that are not granted: ${denied.join(', ')}`,
      );
  };
}
