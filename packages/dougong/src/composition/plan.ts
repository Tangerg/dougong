import { DougongError } from '../errors.js';
import { captureData } from './data.js';
import type { Declaration, Declarations, Edit } from './edits.js';
import { Graph, type Binding } from './graph.js';

export interface PlannedChange {
  readonly installation: string;
  // A restarted Installation keeps its declaration while a provider of its Services changes.
  readonly kind: 'installed' | 'updated' | 'removed' | 'restarted';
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
    return { installation, kind: before === after ? 'restarted' : 'updated' };
  });
  return { revision: current.revision, changes, bindings: target.graph.bindings };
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
