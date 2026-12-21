import { globSync, statSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { dirname, relative, resolve, sep } from 'node:path';
import * as typescript from 'typescript/ast';
import { SymbolFlags } from 'typescript/sync';
import { compilerOptions } from './compiler-options.mjs';

const sourceExtensions = ['ts', 'mts', 'cts', 'tsx', 'js', 'mjs', 'cjs', 'jsx'];

function workspaceFile(file) {
  return !file.startsWith('../') && !file.split('/').includes('node_modules');
}

function moduleSpecifier(node, checker, globalRequire) {
  if (typescript.isImportDeclaration(node) || typescript.isExportDeclaration(node))
    return node.moduleSpecifier;
  if (typescript.isImportTypeNode(node) && typescript.isLiteralTypeNode(node.argument))
    return node.argument.literal;
  if (typescript.isExternalModuleReference(node)) return node.expression;
  if (!typescript.isCallExpression(node)) return;
  const callee = node.expression;
  if (callee.kind === typescript.SyntaxKind.ImportKeyword) return node.arguments[0];
  if (
    typescript.isIdentifier(callee)
    && callee.text === 'require'
    && checker.getSymbolAtLocation(callee) === globalRequire
  )
    return node.arguments[0];
}

export function analyzeDependencies(api, workspace = process.cwd()) {
  const extensionPattern = sourceExtensions.join(',');
  const roots = globSync(
    [
      '*',
      'packages/**/*',
      'examples/**/*',
      'shared/**/*',
      'tooling/**/*',
      'docs/.vitepress/**/*',
    ].map((root) => `${root}.{${extensionPattern}}`),
    {
      cwd: workspace,
      exclude: [
        '**/node_modules/**',
        'packages/*/dist/**',
        'docs/.vitepress/dist/**',
        'docs/.vitepress/cache/**',
      ],
    },
  )
    .sort()
    .map((file) => resolve(workspace, file));
  const options = {
    ...compilerOptions(api, resolve(workspace, 'tsconfig.base.json')),
    allowJs: true,
  };
  // The program's import list omits global require() calls in TypeScript files.
  const resolver = api.createModuleResolver(options);
  const program = api.createProgram(roots, options, { moduleResolver: resolver });
  const { checker } = program.getProject();
  const globalRequire = checker.resolveName('require', SymbolFlags.Value);
  const modules = new Map();
  const unresolved = [];
  const relativePath = (file) => relative(workspace, file).split(sep).join('/');

  for (const fileName of program.getSourceFileNames()) {
    const file = relativePath(fileName);
    if (!workspaceFile(file) || /^packages\/[^/]+\/dist\//.test(file)) continue;
    const directory = dirname(fileName);
    const source = program.getSourceFile(fileName);
    const imports = [];
    const dependencies = new Set();
    const visit = (node) => {
      const literal = moduleSpecifier(node, checker, globalRequire);
      if (literal && typescript.isStringLiteralLikeNode(literal)) {
        const specifier = literal.text;
        const builtin = isBuiltin(specifier) || specifier.startsWith('node:');
        let target;
        if (!builtin) {
          const { resolvedModule } = resolver.resolveModuleName(
            specifier,
            directory,
            program.getModeForUsageLocation(fileName, literal),
          );
          if (resolvedModule) {
            target = relativePath(resolvedModule.resolvedFileName);
            if (workspaceFile(target)) dependencies.add(target);
          } else if (
            typescript.isImportDeclaration(node)
            && !node.importClause
            && specifier.startsWith('.')
            && statSync(resolve(directory, specifier), { throwIfNoEntry: false })?.isFile()
          ) {
            // Site styles are side-effect imports checked on disk, outside the source module graph.
            target = relativePath(resolve(directory, specifier));
          } else {
            unresolved.push(`${file}: unresolved import '${specifier}'`);
          }
        }
        imports.push({ node, specifier, target });
      }
      node.forEachChild(visit);
    };
    visit(source);
    modules.set(file, { source, imports, dependencies });
  }
  return { modules, program, unresolved };
}

export function findDependencyCycle(modules) {
  const visited = new Set();
  const active = new Map();
  const path = [];
  const visit = (file) => {
    const position = active.get(file);
    if (position !== undefined) return [...path.slice(position), file];
    const module = modules.get(file);
    if (!module || visited.has(file)) return;

    active.set(file, path.length);
    path.push(file);
    for (const dependency of module.dependencies) {
      const cycle = visit(dependency);
      if (cycle) return cycle;
    }
    path.pop();
    active.delete(file);
    visited.add(file);
  };
  for (const file of modules.keys()) {
    const cycle = visit(file);
    if (cycle) return cycle;
  }
}
