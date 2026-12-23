import { DougongError } from '../errors.js';
import { captureData } from './data.js';
import type { Declaration, Declarations, Edit } from './edits.js';
import { Graph, type Binding } from './graph.js';

export type PlannedChange = { readonly installation: string } & (
  | { readonly kind: 'installed' | 'updated' | 'removed' }
  // Keeps its declaration, but cannot keep the Services it has.
  | { readonly kind: 'restarted'; readonly causes: readonly RestartCause[] }
);

// A Service that another Installation provides from now on, or the same one after it has started
// again itself. An optional one can be without a provider before or afterwards.
export interface RestartCause {
  readonly contract: string;
  readonly previousProvider: string | undefined;
  readonly provider: string | undefined;
}

// What applying the edits would do. Only the Host that made it can apply it, and the Host goes by
// what it has kept, not by what this report says in the meantime.
export interface Plan {
  // The commit this plan was made for. Another commit makes it stale.
  readonly revision: number;
  readonly changes: readonly PlannedChange[];
  readonly bindings: readonly Binding[];
}

// What a commit consists of, apart from the Instances that run it.
export interface Composition {
  readonly phase: 'stopped' | 'running' | 'quarantined';
  // Counts the commits.
  readonly revision: number;
  readonly declarations: Declarations;
  readonly graph: Graph;
}

// The commit a command leads to, and the Installations it stops and starts on the way.
export interface Target extends Composition {
  readonly affected: ReadonlySet<string>;
}

// Changes what is declared and leaves the Host running or stopped, as it is.
export async function compileTarget(
  { phase, revision, declarations: current, graph: previous }: Composition,
  edits: readonly Edit[],
): Promise<Target> {
  const declarations = applyEdits(current, edits);
  const affected = new Set(
    edits.map(({ id }) => id).filter((id) => declarations.get(id) !== current.get(id)),
  );
  // Reports a missing Service or a cycle before it calls the validators of the application.
  const graph = new Graph(declarations);
  for (const id of affected) {
    const declaration = declarations.get(id);
    if (declaration) declarations.set(id, await validate(id, declaration));
  }
  // A consumer binds its Services once, so it restarts with every provider it had or gets.
  if (phase === 'running')
    for (const id of affected)
      for (const consumers of [previous.consumersOf(id), graph.consumersOf(id)])
        for (const consumer of consumers) affected.add(consumer);
  return { phase, revision: revision + 1, declarations, graph, affected };
}

// Starts or stops everything and leaves what is declared as it is.
export function compilePhase(
  { revision, declarations, graph }: Composition,
  phase: 'stopped' | 'running',
): Target {
  return { phase, revision: revision + 1, declarations, graph, affected: new Set(graph.order) };
}

export function describeTarget(current: Composition, target: Target): Plan {
  const changes = Array.from(target.affected, (installation): PlannedChange => {
    const before = current.declarations.get(installation);
    const after = target.declarations.get(installation);
    if (!before) return { installation, kind: 'installed' };
    if (!after) return { installation, kind: 'removed' };
    if (before !== after) return { installation, kind: 'updated' };
    return { installation, kind: 'restarted', causes: findCauses(after, current, target) };
  });
  return { revision: current.revision, changes, bindings: target.graph.bindings };
}

function findCauses(
  { plugin }: Declaration,
  current: Composition,
  { graph, affected }: Target,
): RestartCause[] {
  return plugin.requires.flatMap(({ kind, id: contract }) => {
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
    else declarations.set(id, { ...installed, configuration: edit.configuration });
  }
  return declarations;
}

async function validate(id: string, declaration: Declaration): Promise<Declaration> {
  const { schema } = declaration.plugin;
  if (!schema) return declaration;
  // Its own copy, because a validator may convert what it receives in place.
  const result = await schema['~standard'].validate(structuredClone(declaration.configuration));
  if (!result.issues) return { ...declaration, configuration: captureData(result.value) };
  const problems = result.issues.map(({ message }) => `  - ${message}`).join('\n');
  throw new DougongError(
    'CONFIGURATION_INVALID',
    `The configuration of '${id}' is invalid:\n${problems}`,
    { details: { installations: [id], issues: result.issues } },
  );
}
