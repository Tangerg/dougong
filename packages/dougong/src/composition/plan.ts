import { DougongError } from '../errors.js';
import type { Declaration, Declarations, Edit } from './edits.js';
import { Graph, type Binding } from './graph.js';

export interface PlannedChange {
  readonly installation: string;
  // A restarted Installation keeps its declaration while a provider of its Services changes.
  readonly kind: 'installed' | 'updated' | 'removed' | 'restarted';
}

// What applying the edits would do. Only the Host that made it can apply it.
export interface Plan {
  // The commit this plan was made for. Another commit makes it stale.
  readonly revision: number;
  readonly changes: readonly PlannedChange[];
  readonly bindings: readonly Binding[];
}

export interface Composition {
  readonly declarations: Declarations;
  readonly graph: Graph;
}

// Where a command leads, and the Installations it stops and starts on the way.
export interface Target extends Composition {
  readonly running: boolean;
  readonly affected: ReadonlySet<string>;
}

export async function compileTarget(
  { declarations: current, graph: previous }: Composition,
  edits: readonly Edit[],
  running: boolean,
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
  if (running)
    for (const id of affected)
      for (const consumers of [previous.consumersOf(id), graph.consumersOf(id)])
        for (const consumer of consumers) affected.add(consumer);
  return { declarations, graph, running, affected };
}

export function describeTarget(
  revision: number,
  current: Declarations,
  { declarations, graph, affected }: Target,
): Plan {
  const changes = Array.from(affected, (installation): PlannedChange => {
    const before = current.get(installation);
    const after = declarations.get(installation);
    if (!before) return { installation, kind: 'installed' };
    if (!after) return { installation, kind: 'removed' };
    return { installation, kind: before === after ? 'restarted' : 'updated' };
  });
  return { revision, changes, bindings: graph.bindings };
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
  const schema = declaration.plugin.configuration;
  if (!schema) return declaration;
  const result = await schema['~standard'].validate(declaration.configuration);
  if (!result.issues) return { ...declaration, configuration: structuredClone(result.value) };
  const problems = result.issues.map(({ message }) => `  - ${message}`).join('\n');
  throw new DougongError(
    'CONFIGURATION_INVALID',
    `The configuration of '${id}' is invalid:\n${problems}`,
    { details: { installations: [id], issues: result.issues } },
  );
}
