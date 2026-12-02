#!/usr/bin/env node

import { globSync, readFileSync } from "node:fs";
import { sep } from "node:path";
import typescript from "typescript";
import { workspaceSourceEntrypoints } from "../packages.mjs";
import { analyzeDependencies, findDependencyCycle } from "./analyze-dependencies.mjs";
import { inspectModuleImport } from "./module-import-policy.mjs";
import { architectureRules, sourceExtensions } from "./rules.mjs";
import {
  DeclarationOwnership,
  inspectDeclarationContracts,
  inspectRuntimeEffects,
  inspectVocabulary,
} from "./source-policy.mjs";
import { abbreviatedDeclaration } from "./vocabulary.mjs";

const packageDependencies = {
  dougong: new Set(),
  reactive: new Set(),
  platform: new Set(["dougong"]),
  examples: new Set(["dougong", "reactive", "platform"]),
};

const moduleDependencies = {
  dougong: {
    public: [
      "contracts",
      "primitives",
      "observation",
      "lifetime",
      "events",
      "contributions",
      "composition",
      "inspection",
      "execution",
    ],
    primitives: [],
    contracts: ["primitives"],
    observation: ["contracts", "primitives"],
    lifetime: ["contracts", "primitives", "observation"],
    events: ["contracts", "primitives", "lifetime"],
    contributions: ["contracts", "primitives", "lifetime", "observation"],
    composition: ["contracts", "primitives", "lifetime", "events", "contributions", "observation"],
    inspection: ["contracts", "primitives", "lifetime", "composition", "observation"],
    execution: [
      "contracts",
      "primitives",
      "lifetime",
      "events",
      "contributions",
      "composition",
      "inspection",
      "observation",
    ],
  },
  reactive: { public: [] },
  platform: {
    public: ["artifacts", "loaders", "admission", "catalog", "activation", "errors"],
    errors: [],
    artifacts: ["errors"],
    loaders: ["artifacts", "errors"],
    admission: ["artifacts", "errors"],
    catalog: ["artifacts", "errors"],
    activation: ["artifacts", "admission", "loaders", "catalog", "errors"],
  },
};

const { modules, program } = analyzeDependencies();
const cycle = findDependencyCycle(modules);
if (cycle) {
  console.error(`[check-architecture] Found a circular dependency:\n  ${cycle.join(" > ")}`);
  console.error(
    "Move the shared protocol to its owning lower responsibility before adding the dependency.",
  );
  process.exit(1);
}

const publicEntries = workspaceSourceEntrypoints(process.cwd());
const publicImports = [...publicEntries.keys()];
const publicFiles = new Set(publicEntries.values());
const failures = [];
const checker = program.getTypeChecker();
const declarationOwnership = new DeclarationOwnership(program);

function location(path) {
  if (path.startsWith("examples/")) return { package: "examples", module: undefined };
  const match = /^packages\/([^/]+)\/src\/(.+)$/.exec(path);
  if (!match) return undefined;
  const [, name, relative] = match;
  if (publicFiles.has(path)) return { package: name, module: "public" };
  const module = relative.includes("/")
    ? relative.split("/")[0]
    : name === "reactive"
      ? undefined
      : "undeclared";
  return { package: name, module };
}

function violation(file, rule, message, node, source) {
  if (!architectureRules.has(rule)) throw new Error(`Unknown architecture rule ${rule}`);
  const line = node
    ? ":" + (source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1)
    : "";
  failures.push(`${file}${line}: [${rule}] ${message}`);
}

for (const [file, { source, imports, dependencies }] of modules) {
  const text = source.text;
  const owner = location(file);
  const test = /\/test\//.test(file);
  const typedAssertions = file.endsWith("/public-api.types.ts");
  const sourceContext = Object.freeze({ file, source, owner, test, typedAssertions });
  const report = (rule, message, node) => violation(file, rule, message, node, source);
  if (/@ts-(?:ignore|nocheck)\b/.test(text))
    violation(file, "types.suppressions", "silent TypeScript suppressions are forbidden");
  if (/@ts-expect-error\b/.test(text) && !typedAssertions)
    violation(file, "types.suppressions", "expected type errors belong in public-api.types.ts");

  if (owner) {
    if (!Object.hasOwn(packageDependencies, owner.package))
      violation(file, "ownership.package", "source package has no declared responsibility");
    const boundaries = moduleDependencies[owner.package];
    if (owner.module === "public") {
      for (const statement of source.statements) {
        if (
          !typescript.isExportDeclaration(statement) ||
          !statement.exportClause ||
          !typescript.isNamedExports(statement.exportClause)
        ) {
          violation(
            file,
            "exports.public",
            "public entrypoints contain only explicit named re-exports",
            statement,
            source,
          );
        }
      }
    }
    if (boundaries && owner.module && !Object.hasOwn(boundaries, owner.module))
      violation(
        file,
        "ownership.module",
        `module '${owner.module}' has no declared responsibility`,
      );
    for (const dependency of dependencies) {
      const target = location(dependency);
      if (!target) continue;
      if (owner.package !== target.package) {
        if (!packageDependencies[owner.package]?.has(target.package))
          violation(
            file,
            "direction.package",
            `forbidden package direction ${owner.package} -> ${target.package}: ${dependency}`,
          );
      } else if (owner.module && target.module && owner.module !== target.module) {
        if (!boundaries?.[owner.module]?.includes(target.module))
          violation(
            file,
            "direction.module",
            `forbidden responsibility direction ${owner.module} -> ${target.module}: ${dependency}`,
          );
      }
    }
  }

  if (owner && !test)
    for (const reference of imports)
      inspectModuleImport(reference, sourceContext, publicEntries, report);

  const visit = (node) => {
    inspectDeclarationContracts(node, checker, sourceContext, report);
    if (owner && !test) {
      inspectVocabulary(node, publicImports, report);
      inspectRuntimeEffects(node, owner, report);
      declarationOwnership.inspect(node, sourceContext, report);
    }
    typescript.forEachChild(node, visit);
  };
  visit(source);
}

// Node tooling shares naming ownership, but does not belong to the portable runtime graph.
for (const path of globSync(`tooling/**/*.{${sourceExtensions.join(",")}}`, {
  exclude: ["tooling/test/**"],
})) {
  const file = path.split(sep).join("/");
  const source = typescript.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    typescript.ScriptTarget.Latest,
    true,
  );
  const visit = (node) => {
    const abbreviated = abbreviatedDeclaration(node, publicImports);
    if (abbreviated) violation(file, "vocabulary.current", abbreviated, node, source);
    typescript.forEachChild(node, visit);
  };
  visit(source);
}

if (failures.length) {
  console.error(
    `[check-architecture] ${failures.length} architecture violation(s):\n${failures.map((value) => "  " + value).join("\n")}`,
  );
  process.exit(1);
}
console.log(
  "[check-architecture] OK: 0 cycles; package directions, responsibility boundaries and source contracts hold.",
);
