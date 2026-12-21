#!/usr/bin/env node

import * as typescript from 'typescript/ast';
import { API } from 'typescript/sync';
import { workspaceSourceEntrypoints } from '../packages.mjs';
import { analyzeDependencies, findDependencyCycle } from './analyze-dependencies.mjs';

const packageDependencies = {
  dougong: new Set(),
  reactive: new Set(),
  platform: new Set(['dougong']),
  examples: new Set(['dougong', 'reactive', 'platform']),
};

// A responsibility may import only the responsibilities listed for it.
const moduleDependencies = {
  dougong: {
    primitives: [],
    errors: ['primitives'],
    contracts: ['primitives'],
    observation: ['errors', 'primitives'],
    lifetime: ['errors', 'primitives', 'observation'],
    events: ['contracts', 'errors', 'primitives', 'lifetime'],
    contributions: ['contracts', 'errors', 'primitives', 'lifetime', 'observation'],
    composition: [
      'contracts',
      'errors',
      'primitives',
      'lifetime',
      'events',
      'contributions',
      'observation',
    ],
    inspection: ['errors', 'primitives', 'lifetime', 'composition', 'observation'],
    execution: [
      'contracts',
      'errors',
      'primitives',
      'lifetime',
      'events',
      'contributions',
      'composition',
      'inspection',
      'observation',
    ],
  },
  reactive: {},
  platform: {
    errors: [],
    artifacts: ['errors'],
    loaders: ['artifacts', 'errors'],
    admission: ['artifacts', 'errors'],
    catalog: ['artifacts', 'errors'],
    activation: ['artifacts', 'admission', 'loaders', 'catalog', 'errors'],
  },
};

// Every violation is collected, so one run reports the complete state of the graph.
using api = new API();
const { modules, program, unresolved } = analyzeDependencies(api);
const failures = [...unresolved];
const cycle = findDependencyCycle(modules);
if (cycle)
  failures.push(
    `circular dependency ${cycle.join(' > ')}; move the shared protocol to its owning lower responsibility`,
  );

const publicEntries = workspaceSourceEntrypoints(process.cwd());
const publicFiles = new Set(publicEntries.values());
const contractsEntry = publicEntries.get('dougong/contracts');
const { checker } = program.getProject();

function exportedDeclarations(file, names) {
  const source = program.getSourceFile(file);
  return new Set(
    checker
      .getExportsOfModule(checker.getSymbolAtLocation(source))
      .filter((symbol) => names.includes(symbol.name))
      .flatMap((symbol) => symbol.declarations.map((declaration) => declaration.resolve())),
  );
}
const contractFactories = exportedDeclarations('packages/dougong/src/contracts/contracts.ts', [
  'service',
  'event',
  'extensionPoint',
]);
const lifetimeClass = exportedDeclarations('packages/dougong/src/lifetime/lifetime.ts', [
  'Lifetime',
]);
const contractOwners = new Map();

function location(path) {
  if (path.startsWith('examples/src/')) return { package: 'examples', module: undefined };
  const match = /^packages\/([^/]+)\/src\/(.+)$/.exec(path);
  if (!match) return undefined;
  const [, name, relative] = match;
  if (publicFiles.has(path)) return { package: name, module: 'public' };
  const module = relative.includes('/')
    ? relative.split('/')[0]
    : name === 'reactive'
      ? undefined
      : 'undeclared';
  return { package: name, module };
}

for (const [file, { source, imports, dependencies }] of modules) {
  const owner = location(file);
  if (!owner) continue;
  const report = (message, node) => {
    const line = node
      ? `:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`
      : '';
    failures.push(`${file}${line}: ${message}`);
  };
  if (!Object.hasOwn(packageDependencies, owner.package))
    report(`package '${owner.package}' has no declared dependencies`);
  const boundaries = moduleDependencies[owner.package];
  if (owner.module === 'public') {
    for (const statement of source.statements)
      if (
        !typescript.isExportDeclaration(statement)
        || !statement.exportClause
        || !typescript.isNamedExports(statement.exportClause)
      )
        report('public entrypoints contain only explicit named re-exports', statement);
  } else if (boundaries && owner.module && !Object.hasOwn(boundaries, owner.module))
    report(`module '${owner.module}' has no declared responsibility`);

  for (const dependency of dependencies) {
    const target = location(dependency);
    if (!target) continue;
    if (owner.package === 'dougong' && owner.module === 'public') {
      const exposesContracts = target.module === 'contracts' || dependency === contractsEntry;
      if ((file === contractsEntry) !== exposesContracts)
        report(`Contract declarations belong exclusively to dougong/contracts: ${dependency}`);
    }
    if (owner.package !== target.package) {
      if (!packageDependencies[owner.package]?.has(target.package))
        report(`forbidden package direction ${owner.package} -> ${target.package}: ${dependency}`);
    } else if (
      owner.module
      && owner.module !== 'public'
      && target.module
      && owner.module !== target.module
      && !boundaries?.[owner.module]?.includes(target.module)
    )
      report(
        `forbidden responsibility direction ${owner.module} -> ${target.module}: ${dependency}`,
      );
  }

  for (const { node, specifier, target } of imports) {
    if (owner.package === 'reactive' && !specifier.startsWith('.'))
      report('reactive must have zero external imports', node);
    if (!target) continue;
    const targetPackage = location(target)?.package;
    if (!targetPackage && !target.split('/').includes('node_modules'))
      report(`production source cannot import a non-production workspace file: ${target}`, node);
    const publicFile = publicEntries.get(specifier);
    if (publicFile !== undefined && target !== publicFile)
      report(
        `public entrypoint '${specifier}' must resolve to ${publicFile}, found ${target}`,
        node,
      );
    else if (targetPackage && owner.package !== targetPackage && publicFile === undefined)
      report('cross-package references must use a public entrypoint', node);
  }

  const visit = (node) => {
    if (
      typescript.isNewExpression(node)
      && owner.module !== 'lifetime'
      && owner.module !== 'execution'
      && lifetimeClass.has(checker.getResolvedSignature(node).declaration?.resolve()?.parent)
    )
      report('Lifetime roots belong to execution or an existing Lifetime', node);
    if (
      typescript.isCallExpression(node)
      && contractFactories.has(checker.getResolvedSignature(node).declaration?.resolve())
    ) {
      const type = node.arguments[0] && checker.getTypeAtLocation(node.arguments[0]);
      if (type?.isStringLiteralType()) {
        const previous = contractOwners.get(type.value);
        if (previous)
          report(`fixed Contract ID '${type.value}' already belongs to ${previous}`, node);
        else contractOwners.set(type.value, file);
      }
    }
    node.forEachChild(visit);
  };
  visit(source);
}

if (failures.length) {
  console.error(
    `[check-architecture] ${failures.length} violation(s):\n${failures.map((value) => '  ' + value).join('\n')}`,
  );
  process.exitCode = 1;
} else {
  console.log('[check-architecture] OK: no cycles; package and responsibility directions hold.');
}
