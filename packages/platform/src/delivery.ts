import satisfies from 'semver/functions/satisfies.js';
import { DougongError } from 'dougong';
import type { Artifact, ArtifactOrigin } from './artifact.js';

// What is true of the Host afterwards.
export interface Delivery {
  // Every selected Artifact whose manifest lists this event is installed.
  readonly event?: string;
  // The selected Artifacts of these names are installed. Like the ones above, they bring their
  // dependencies with them.
  readonly install?: readonly string[];
  // Nothing is installed under these names, even if something above asks for it.
  readonly remove?: readonly string[];
}

export type DeliveryChange<Reference = unknown> = { readonly name: string } & (
  | { readonly kind: 'installed' | 'updated'; readonly artifact: Artifact<Reference> }
  | { readonly kind: 'removed' }
);

// A Plugin that would be without a dependency it can work with.
export interface DependencyProblem {
  readonly name: string;
  readonly dependency: string;
  readonly range: string;
  // The version it would find.
  readonly version: string | undefined;
}

export interface DeliveryPreview<Reference = unknown> {
  // Dependencies come before the Plugins that need them.
  readonly changes: ReadonlyArray<DeliveryChange<Reference>>;
  // Nothing can be delivered while there are any.
  readonly problems: readonly DependencyProblem[];
}

export function previewDelivery<Reference>(
  { event, install = [], remove = [] }: Delivery,
  selected: ReadonlyMap<string, Artifact<Reference>>,
  installed: ReadonlyMap<string, ArtifactOrigin>,
): DeliveryPreview<Reference> {
  const changes = new Map<string, DeliveryChange<Reference>>();
  for (const name of remove) if (installed.has(name)) changes.set(name, { name, kind: 'removed' });

  const visited = new Set(remove);
  const visit = (name: string) => {
    const artifact = selected.get(name);
    if (!artifact || visited.has(name)) return;
    visited.add(name);
    for (const dependency of Object.keys(artifact.manifest.dependencies)) visit(dependency);
    const revision = installed.get(name)?.revision;
    if (revision !== artifact.revision)
      changes.set(name, { name, kind: revision === undefined ? 'installed' : 'updated', artifact });
  };
  for (const [name, { manifest }] of selected)
    if (event !== undefined && manifest.activation.includes(event)) visit(name);
  for (const name of install) {
    if (!selected.has(name))
      throw new DougongError('ARTIFACT_NOT_SELECTED', `No Artifact of '${name}' is selected`);
    visit(name);
  }
  return { changes: [...changes.values()], problems: findProblems(changes, installed) };
}

function findProblems(
  changes: ReadonlyMap<string, DeliveryChange>,
  installed: ReadonlyMap<string, ArtifactOrigin>,
): DependencyProblem[] {
  if (!changes.size) return [];
  const manifests = new Map(Array.from(installed, ([name, { manifest }]) => [name, manifest]));
  for (const change of changes.values())
    if (change.kind === 'removed') manifests.delete(change.name);
    else manifests.set(change.name, change.artifact.manifest);

  const problems: DependencyProblem[] = [];
  for (const { name, dependencies } of manifests.values())
    for (const [dependency, range] of Object.entries(dependencies)) {
      // A problem that existed before does not concern this delivery.
      if (!changes.has(name) && !changes.has(dependency)) continue;
      const version = manifests.get(dependency)?.version;
      if (version === undefined || !satisfies(version, range))
        problems.push({ name, dependency, range, version });
    }
  return problems;
}
