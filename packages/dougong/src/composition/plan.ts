import { captureCloneable, type PlainData } from '../data.js';
import { DougongError } from '../errors.js';
import { captureEdits, type Declaration, type Declarations, type Edit } from './edits.js';
import { Graph, type Binding } from './graph.js';

export type PlannedChange = {
  readonly installation: string;
  /** Where its Plugin came from until now. Undefined if it was not installed or did not say. */
  readonly previousOrigin: PlainData;
  /** Where its Plugin comes from afterwards. Undefined if it is removed or does not say. */
  readonly origin: PlainData;
} & (
  | { readonly kind: 'installed' | 'updated' | 'removed' }
  | { readonly kind: 'restarted'; readonly causes: readonly RestartCause[] }
);

/**
 * A Service that the Installation has to get again. Both providers are the same when that provider
 * restarts itself. A provider is undefined when nothing provides the optional Service.
 */
export interface RestartCause {
  readonly contract: string;
  readonly previousProvider: string | undefined;
  readonly provider: string | undefined;
}

/** What the edits would do. Only the Host that made it can apply it. Changing it has no effect. */
export interface Plan {
  /** The commit it was made for. Another commit makes it stale. */
  readonly revision: number;
  readonly changes: readonly PlannedChange[];
  readonly bindings: readonly Binding[];
}

export interface Composition {
  readonly phase: 'stopped' | 'running' | 'quarantined';
  readonly revision: number;
  readonly declarations: Declarations;
  readonly graph: Graph;
}

export interface Target extends Composition {
  readonly affected: ReadonlySet<string>;
}

export async function compileEdits(
  { phase, revision, declarations: current, graph: previous }: Composition,
  given: readonly Edit[],
): Promise<Target> {
  const edits = captureEdits(given);
  const declarations = applyEdits(current, edits);
  const affected = new Set(
    edits.map(({ id }) => id).filter((id) => declarations.get(id) !== current.get(id)),
  );
  const graph = new Graph(declarations);
  for (const id of affected) {
    const declaration = declarations.get(id);
    if (!declaration) continue;
    const copyConfiguration = await validate(id, declaration);
    declarations.set(id, { ...declaration, copyConfiguration });
  }
  if (phase === 'running') addConsumers(affected, [previous, graph]);
  return { phase, revision: revision + 1, declarations, graph, affected };
}

export function compilePhase(
  { revision, declarations, graph }: Composition,
  phase: 'stopped' | 'running',
): Target {
  return {
    phase,
    revision: revision + 1,
    declarations,
    graph,
    affected: new Set(graph.startOrder),
  };
}

export function describeTarget(current: Composition, target: Target): Plan {
  const changes = Array.from(target.affected, (installation): PlannedChange => {
    const before = current.declarations.get(installation);
    const after = target.declarations.get(installation);
    const change = { installation, previousOrigin: before?.origin, origin: after?.origin };
    if (!before) return { ...change, kind: 'installed' };
    if (!after) return { ...change, kind: 'removed' };
    if (before !== after) return { ...change, kind: 'updated' };
    return { ...change, kind: 'restarted', causes: findCauses(after, current, target) };
  });
  return { revision: current.revision, changes, bindings: target.graph.bindings };
}

function findCauses(
  { plugin }: Declaration,
  current: Composition,
  { graph, affected }: Target,
): RestartCause[] {
  return Object.values(plugin.requires).flatMap(({ kind, id: contract }) => {
    if (kind === 'extensionPoint') return [];
    const previousProvider = current.graph.providerOf(contract);
    const provider = graph.providerOf(contract);
    const keptRunning =
      previousProvider === provider && (provider === undefined || !affected.has(provider));
    return keptRunning ? [] : [{ contract, previousProvider, provider }];
  });
}

function applyEdits(current: Declarations, edits: readonly Edit[]) {
  const declarations = new Map(current);
  for (const edit of edits) {
    const { id } = edit;
    const installed = declarations.get(id);
    if (edit.kind === 'install') {
      if (installed)
        throw new DougongError('INSTALLATION_CONFLICT', `'${id}' is already installed`, {
          details: { installations: [id] },
        });
      declarations.set(id, edit.declaration);
      continue;
    }
    if (!installed)
      throw new DougongError('INSTALLATION_MISSING', `'${id}' is not installed`, {
        details: { installations: [id] },
      });
    if (edit.kind === 'replace') declarations.set(id, edit.declaration);
    else if (edit.kind === 'remove') declarations.delete(id);
    else declarations.set(id, { ...installed, copyConfiguration: edit.copyConfiguration });
  }
  return declarations;
}

async function validate(
  id: string,
  { plugin, copyConfiguration }: Declaration,
): Promise<() => unknown> {
  if (!plugin.configuration) return copyConfiguration;
  const result = await plugin.configuration['~standard'].validate(copyConfiguration());
  const { issues } = result;
  if (!issues) return captureCloneable(result.value);
  const problems = issues.map(({ message }) => `  - ${message}`).join('\n');
  throw new DougongError(
    'CONFIGURATION_INVALID',
    `The configuration of '${id}' is invalid:\n${problems}`,
    { details: { installations: [id], issues } },
  );
}

function addConsumers(affected: Set<string>, graphs: readonly Graph[]) {
  for (const id of affected)
    for (const graph of graphs)
      for (const consumer of graph.consumersOf(id)) affected.add(consumer);
}
