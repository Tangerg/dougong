#!/usr/bin/env node

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { parse } from "node:path";
import typescript from "typescript";
import { workspaceSourceEntrypoints } from "../packages.mjs";
import { analyzeDependencies, findDependencyCycle } from "./analyze-dependencies.mjs";
import { inspectModuleImport } from "./module-import-policy.mjs";
import { architectureRules } from "./rules.mjs";
import {
  DeclarationOwnership,
  inspectDeclarationContracts,
  inspectVocabulary,
} from "./source-policy.mjs";

const packageDependencies = {
  dougong: new Set(),
  reactive: new Set(),
  platform: new Set(["dougong"]),
  examples: new Set(["dougong", "reactive", "platform"]),
};

const moduleDependencies = {
  dougong: {
    primitives: [],
    errors: ["primitives"],
    contracts: ["errors", "primitives"],
    observation: ["errors", "primitives"],
    lifetime: ["errors", "primitives", "observation"],
    events: ["contracts", "errors", "primitives", "lifetime"],
    contributions: ["contracts", "errors", "primitives", "lifetime", "observation"],
    composition: [
      "contracts",
      "errors",
      "primitives",
      "lifetime",
      "events",
      "contributions",
      "observation",
    ],
    inspection: ["errors", "primitives", "lifetime", "composition", "observation"],
    execution: [
      "contracts",
      "errors",
      "primitives",
      "lifetime",
      "events",
      "contributions",
      "composition",
      "inspection",
      "observation",
    ],
  },
  reactive: {},
  platform: {
    errors: [],
    artifacts: ["errors"],
    loaders: ["artifacts", "errors"],
    admission: ["artifacts", "errors"],
    catalog: ["artifacts", "errors"],
    activation: ["artifacts", "admission", "loaders", "catalog", "errors"],
  },
};

// Every violation is collected, so one run reports the complete state of the graph.
const { modules, program, unresolved } = analyzeDependencies();
const failures = [...unresolved];
const cycle = findDependencyCycle(modules);
if (cycle)
  failures.push(
    `circular dependency ${cycle.join(" > ")}; move the shared protocol to its owning lower responsibility`,
  );

const publicEntries = workspaceSourceEntrypoints(process.cwd());
const publicImports = [...publicEntries.keys()];
const publicFiles = new Set(publicEntries.values());
const usedDirections = new Map();
const checker = program.getTypeChecker();
const declarationOwnership = new DeclarationOwnership(program);

function location(path) {
  if (path.startsWith("examples/src/")) return { package: "examples", module: undefined };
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

function responsibility(owner, file) {
  if (owner.package === "examples") return "examples";
  return owner.package + "/" + (owner.module ?? parse(file).name);
}

function violation(file, rule, message, node, source) {
  if (!architectureRules.has(rule)) throw new Error(`Unknown architecture rule ${rule}`);
  const line = node
    ? ":" + (source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1)
    : "";
  failures.push(`${file}${line}: [${rule}] ${message}`);
}

for (const [file, { source, imports, dependencies }] of modules) {
  const owner = location(file);
  // Repository-owned sources outside the packages still speak the current vocabulary.
  const repositorySource = /^(?:tooling|shared)\//.test(file);
  const test = /^(?:packages\/[^/]+|examples|tooling)\/test\//.test(file);
  const typedAssertions = test && file.endsWith("/public-api.types.ts");
  const sourceContext = Object.freeze({ file, owner });
  const report = (rule, message, node) => violation(file, rule, message, node, source);
  // These are the directives the compiler parsed, including in JavaScript tooling.
  const directives = source.commentDirectives ?? [];
  if (
    source.pragmas.has("ts-nocheck") ||
    directives.some(({ type }) => type === typescript.CommentDirectiveType.Ignore)
  )
    violation(file, "types.suppressions", "silent TypeScript suppressions are forbidden");
  if (
    !typedAssertions &&
    directives.some(({ type }) => type === typescript.CommentDirectiveType.ExpectError)
  )
    violation(file, "types.suppressions", "expected type errors belong in public-api.types.ts");

  if (owner) {
    const name = responsibility(owner, file);
    const used = usedDirections.get(name) ?? new Set();
    usedDirections.set(name, used);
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
    } else if (boundaries && owner.module && !Object.hasOwn(boundaries, owner.module))
      violation(
        file,
        "ownership.module",
        `module '${owner.module}' has no declared responsibility`,
      );
    for (const dependency of dependencies) {
      const target = location(dependency);
      if (!target) continue;
      const targetName = responsibility(target, dependency);
      if (name !== targetName) used.add(targetName);
      if (owner.package !== target.package) {
        if (!packageDependencies[owner.package]?.has(target.package))
          violation(
            file,
            "direction.package",
            `forbidden package direction ${owner.package} -> ${target.package}: ${dependency}`,
          );
      } else if (
        owner.module &&
        owner.module !== "public" &&
        target.module &&
        owner.module !== target.module
      ) {
        if (!boundaries?.[owner.module]?.includes(target.module))
          violation(
            file,
            "direction.module",
            `forbidden responsibility direction ${owner.module} -> ${target.module}: ${dependency}`,
          );
      }
    }
    for (const reference of imports)
      inspectModuleImport(
        reference,
        owner.package,
        reference.target && location(reference.target)?.package,
        publicEntries,
        report,
      );
  }

  const visit = (node) => {
    inspectDeclarationContracts(node, checker, report);
    if (owner || (repositorySource && !test)) inspectVocabulary(node, publicImports, owner, report);
    if (owner) declarationOwnership.inspect(node, sourceContext, report);
    typescript.forEachChild(node, visit);
  };
  visit(source);
}

const mapFile = "engineering/module-dependencies.md";
const rows = [...usedDirections.keys()].sort().map((name) => {
  const used = [...usedDirections.get(name)].sort().map((target) => `\`${target}\``);
  return `| \`${name}\` | ${used.join("、") || "—"} |`;
});
const map = [
  "# 生产模块的直接依赖",
  "",
  "由 `pnpm check:architecture --write-map` 从 TypeScript 模块图生成。包含类型依赖，`public` 表示包清单声明的公开入口。",
  "",
  "| 模块 | 直接依赖 |",
  "| --- | --- |",
  ...rows,
  "",
].join("\n");
const recorded = existsSync(mapFile) ? readFileSync(mapFile, "utf8") : "";
if (process.argv.includes("--write-map")) writeFileSync(mapFile, map);
else if (recorded !== map) {
  const recordedRows = new Set(recorded.split("\n"));
  const changed = rows.filter((row) => !recordedRows.has(row)).map((row) => row.split(" | ")[0]);
  failures.push(
    `${mapFile}: run pnpm check:architecture --write-map to record ${changed.join(", ") || "removed modules"}`,
  );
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
