import { DougongError } from 'dougong';
import type { Manifest, ManifestInput } from './manifest.js';

// One build of a Plugin.
export interface Artifact<Reference = unknown> {
  // Tells the builds of a name apart, even those of one version.
  readonly revision: string;
  readonly manifest: Manifest;
  // What the loader needs to find the module, for example its URL.
  readonly reference: Reference;
}

export type ArtifactInput<Reference> = Omit<Artifact<Reference>, 'manifest'> & {
  readonly manifest: ManifestInput;
};

// What an Installation remembers about the Artifact it was made from.
export interface ArtifactOrigin {
  readonly revision: string;
  readonly manifest: Manifest;
}

// An application can give its own Installations any origin, even one that looks similar.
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

// Returns the Plugin that a module declares, or a Promise of it.
export type Loader<Reference> = (reference: Reference) => unknown;

// Throws or rejects if the Artifact must not be loaded. Code that has been loaded is not restricted
// any further.
export type Authorizer<Reference> = (artifact: Artifact<Reference>) => unknown;

// Loads the default export of an ES module.
export async function importPlugin(url: string): Promise<unknown> {
  const module = await import(/* @vite-ignore */ url);
  return module.default;
}

// Refuses Artifacts that need any other permission.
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
