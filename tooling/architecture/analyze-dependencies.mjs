import { globSync } from "node:fs";
import { isBuiltin } from "node:module";
import { dirname, relative, resolve, sep } from "node:path";
import typescript from "typescript";
import { compilerOptions } from "./compiler-options.mjs";
import { sourceExtensions } from "./rules.mjs";

function workspaceFile(file) {
  return !file.startsWith("../") && !file.split("/").includes("node_modules");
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
    typescript.isIdentifier(callee) &&
    callee.text === "require" &&
    checker.getSymbolAtLocation(callee) === globalRequire
  )
    return node.arguments[0];
}

export function analyzeDependencies(workspace = process.cwd()) {
  const options = compilerOptions(resolve(workspace, "tsconfig.base.json"), { allowJs: true });
  const extensionPattern = sourceExtensions.join(",");
  const roots = globSync(
    [
      "*",
      "packages/**/*",
      "examples/**/*",
      "shared/**/*",
      "tooling/**/*",
      "docs/.vitepress/**/*",
    ].map((root) => `${root}.{${extensionPattern}}`),
    {
      cwd: workspace,
      exclude: [
        "**/node_modules/**",
        "packages/*/dist/**",
        "docs/.vitepress/dist/**",
        "docs/.vitepress/cache/**",
      ],
    },
  )
    .sort()
    .map((file) => resolve(workspace, file));
  const program = typescript.createProgram(roots, options);
  const checker = program.getTypeChecker();
  const globalRequire = checker.resolveName(
    "require",
    undefined,
    typescript.SymbolFlags.Value,
    false,
  );
  const cache = typescript.createModuleResolutionCache(
    workspace,
    typescript.sys.useCaseSensitiveFileNames ? (file) => file : (file) => file.toLowerCase(),
    options,
  );
  const modules = new Map();
  const unresolved = new Set();
  const relativePath = (file) => relative(workspace, file).split(sep).join("/");

  for (const source of program.getSourceFiles()) {
    const file = relativePath(source.fileName);
    if (!workspaceFile(file) || /^packages\/[^/]+\/dist\//.test(file)) continue;
    const imports = [];
    const dependencies = new Set();
    const visit = (node) => {
      const literal = moduleSpecifier(node, checker, globalRequire);
      if (literal && typescript.isStringLiteralLike(literal)) {
        const specifier = literal.text;
        const builtin = isBuiltin(specifier) || specifier.startsWith("node:");
        let target;
        if (!builtin) {
          const resolved = typescript.resolveModuleName(
            specifier,
            source.fileName,
            options,
            typescript.sys,
            cache,
            undefined,
            program.getModeForUsageLocation(source, literal),
          ).resolvedModule;
          if (resolved) {
            target = relativePath(resolved.resolvedFileName);
            if (workspaceFile(target)) dependencies.add(target);
          } else if (
            typescript.isImportDeclaration(node) &&
            !node.importClause &&
            specifier.startsWith(".") &&
            typescript.sys.fileExists(resolve(dirname(source.fileName), specifier))
          ) {
            // Site styles are side-effect imports checked on disk, outside the source module graph.
            target = relativePath(resolve(dirname(source.fileName), specifier));
          } else {
            unresolved.add(specifier);
          }
        }
        imports.push({ node, specifier, builtin, target });
      }
      typescript.forEachChild(node, visit);
    };
    visit(source);
    modules.set(file, { source, imports, dependencies });
  }
  if (unresolved.size) {
    throw new Error(
      `Dependency analysis could not resolve imports:\n${[...unresolved].sort().join("\n")}`,
    );
  }
  return { modules, program };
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
