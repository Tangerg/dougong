// Inspect emitted declarations because runtime export checks cannot see type-only exports or inferred any.
import PACKAGES from "./public-api.json" with { type: "json" };
import { existsSync, globSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import typescript from "typescript";
import { loadConfigFromFile } from "vite";
import { declarationSurface } from "./declaration-surface.mjs";
import { abbreviatedDeclaration, retiredVocabulary } from "./vocabulary.mjs";
import { packageEntrypoints, publishedDirectories } from "../packages.mjs";
import { runtimeBaseline } from "../runtime-baseline.mjs";
import { runtimeProjectionChanges } from "../runtime-projections.mjs";

const retiredIdentifiers = new Set(retiredVocabulary);
const publicImports = Object.keys(PACKAGES);

function difference(actual, expected) {
  const expectedSet = new Set(expected);
  const actualSet = new Set(actual);
  return {
    added: actual.filter((name) => !expectedSet.has(name)),
    missing: expected.filter((name) => !actualSet.has(name)),
  };
}

// Built packages must match public-api.json in their runtime exports and declarations, use the
// shared runtime baseline, and keep any type and retired vocabulary out of their declarations.
export async function inspectPackageSurfaces() {
  const failures = [];
  const surfaces = new Map();
  for (const { path } of runtimeProjectionChanges(
    new URL("./", pathToFileURL(resolve("package.json"))),
  ))
    failures.push(
      `${path}: runtime projection differs from tooling/runtime-baseline.mjs; run pnpm generate:runtime`,
    );
  for (const directory of [...publishedDirectories, "examples"]) {
    const configurationPath = `${directory}/vite.config.ts`;
    const configuration = await loadConfigFromFile(
      { command: "build", mode: "production" },
      resolve(configurationPath),
      resolve(directory),
    );
    if (!isDeepStrictEqual(configuration?.config.build?.target, runtimeBaseline.buildTargets)) {
      failures.push(
        `${configurationPath}: emitted syntax does not use the shared runtime baseline`,
      );
    }
  }
  for (const directory of publishedDirectories) {
    const manifest = JSON.parse(readFileSync(`${directory}/package.json`, "utf8"));
    for (const { specifier, types, module } of packageEntrypoints(manifest)) {
      if (!Object.hasOwn(PACKAGES, specifier))
        failures.push(`${specifier}: undeclared public entrypoint`);
      for (const target of [types, module]) {
        if (!existsSync(resolve(directory, target)))
          failures.push(`${specifier}: missing exported file ${target}`);
      }
      if (Object.hasOwn(PACKAGES, specifier) && existsSync(resolve(directory, module))) {
        const exports = await import(pathToFileURL(resolve(directory, module)).href);
        const { added, missing } = difference(Object.keys(exports), PACKAGES[specifier].values);
        for (const name of added)
          failures.push(`${specifier}: undeclared runtime export '${name}'`);
        for (const name of missing) failures.push(`${specifier}: missing runtime export '${name}'`);
      }
      if (existsSync(resolve(directory, types)))
        surfaces.set(specifier, declarationSurface(resolve(directory, types)));
    }
  }
  for (const name of Object.keys(PACKAGES)) {
    if (!surfaces.has(name)) failures.push(`${name}: missing public entrypoint or declaration`);
  }

  for (const file of publishedDirectories.flatMap((directory) =>
    globSync(`${directory}/dist/**/*.d.{ts,mts,cts}`),
  )) {
    const source = typescript.createSourceFile(
      file,
      readFileSync(file, "utf8"),
      typescript.ScriptTarget.Latest,
      true,
      typescript.ScriptKind.TS,
    );
    const visit = (node) => {
      const abbreviated = abbreviatedDeclaration(node, publicImports);
      if (abbreviated) failures.push(`${file}: ${abbreviated}`);
      if (typescript.isIdentifier(node) && retiredIdentifiers.has(node.text))
        failures.push(
          `${file}: retired identifier '${node.text}' appears in its declaration surface`,
        );
      if (node.kind === typescript.SyntaxKind.AnyKeyword) {
        const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
        failures.push(`${file}:${line}: declaration surface contains an any type`);
      }
      typescript.forEachChild(node, visit);
    };
    visit(source);
  }

  for (const [name, expectedSurface] of Object.entries(PACKAGES)) {
    const surface = surfaces.get(name);
    if (!surface) continue;

    if (expectedSurface.values && expectedSurface.types) {
      for (const [kind, expected] of [
        ["value", expectedSurface.values],
        ["type", expectedSurface.types],
      ]) {
        const { added, missing } = difference(surface[`${kind}s`], expected);
        for (const item of added) failures.push(`${name}: undeclared ${kind} export '${item}'`);
        for (const item of missing) failures.push(`${name}: missing ${kind} export '${item}'`);
      }
    }
  }
  return { failures, surfaces };
}
