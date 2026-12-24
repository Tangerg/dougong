import { DougongError } from 'dougong';
import type { Artifact, ArtifactOrigin } from './artifact.js';
import { isInRange } from './manifest.js';

/** What is true of the Host afterwards. Artifacts are installed with their dependencies. */
export interface Delivery {
  /** Every selected Artifact that lists this event in its `activation` is installed. */
  readonly event?: string;
  /** The selected Artifacts of these names are installed. */
  readonly install?: readonly string[];
  /** Nothing is installed under these names, even if `event` or `install` asks for it. */
  readonly remove?: readonly string[];
}

export interface CapturedDelivery {
  readonly event: string | undefined;
  readonly install: readonly string[];
  readonly remove: readonly string[];
}

export type DeliveryChange<Reference = unknown> = { readonly name: string } & (
  | { readonly kind: 'installed' | 'updated'; readonly artifact: Artifact<Reference> }
  | { readonly kind: 'removed' }
);

export interface DependencyProblem {
  readonly name: string;
  readonly dependency: string;
  readonly range: string;
  /** The version that would be installed, if any. */
  readonly version: string | undefined;
}

export interface DeliveryPreview<Reference = unknown> {
  readonly changes: ReadonlyArray<DeliveryChange<Reference>>;
  /** While there are any, the delivery is refused. */
  readonly problems: readonly DependencyProblem[];
}

export function captureDelivery({ event, install = [], remove = [] }: Delivery): CapturedDelivery {
  return { event, install: [...install], remove: [...remove] };
}

export function previewDelivery<Reference>(
  { event, install, remove }: CapturedDelivery,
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
      const existedBefore = !changes.has(name) && !changes.has(dependency);
      if (existedBefore) continue;
      const version = manifests.get(dependency)?.version;
      if (version === undefined || !isInRange(version, range))
        problems.push({ name, dependency, range, version });
    }
  return problems;
}
