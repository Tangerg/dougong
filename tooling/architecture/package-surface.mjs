// Inspect emitted declarations because runtime export checks cannot see type-only exports or inferred any.
import PACKAGES from "./public-api.json" with { type: "json" };
import { existsSync, globSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { inspectDeclarations } from "./declaration-surface.mjs";
import { packageEntrypoints, publishedDirectories } from "../packages.mjs";

function difference(actual, expected) {
  const expectedSet = new Set(expected);
  const actualSet = new Set(actual);
  return {
    added: actual.filter((name) => !expectedSet.has(name)),
    missing: expected.filter((name) => !actualSet.has(name)),
  };
}

// Built packages must match public-api.json in their runtime exports and declarations, and keep
// any type and retired vocabulary out of their declarations.
export async function inspectPackageSurfaces() {
  const failures = [];
  const entries = new Map();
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
      const declaration = join(directory, types);
      if (existsSync(declaration)) entries.set(specifier, declaration);
    }
  }
  const shippedFiles = publishedDirectories.flatMap((directory) =>
    globSync(`${directory}/dist/**/*.d.{ts,mts,cts}`),
  );
  const { surfaces, failures: declarationFailures } = inspectDeclarations(entries, shippedFiles);
  failures.push(...declarationFailures);
  for (const name of Object.keys(PACKAGES)) {
    if (!surfaces.has(name)) failures.push(`${name}: missing public entrypoint or declaration`);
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
