import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

import { analyzeDependencies, findDependencyCycle } from "../architecture/analyze-dependencies.mjs";

function analyze(sources) {
  const workspace = mkdtempSync(join(tmpdir(), "dougong-dependency-analysis-"));
  try {
    const files = {
      "tsconfig.base.json": JSON.stringify({
        compilerOptions: { module: "ESNext", moduleResolution: "Bundler", noLib: true, types: [] },
      }),
      "packages/model.ts": "export interface Model { value: string }",
      "packages/lazy.ts": "export const value = 1;",
      "node_modules/esm-only/package.json": JSON.stringify({
        name: "esm-only",
        type: "module",
        exports: { "./plugin": { import: { types: "./plugin.d.mts", default: "./plugin.mjs" } } },
      }),
      "node_modules/esm-only/plugin.d.mts": "export declare const plugin: string;",
      "node_modules/esm-only/plugin.mjs": 'export const plugin = "plugin";',
      ...sources,
    };
    for (const [path, content] of Object.entries(files)) {
      const absolute = join(workspace, path);
      mkdirSync(join(absolute, ".."), { recursive: true });
      writeFileSync(absolute, content);
    }
    return analyzeDependencies(workspace).modules;
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
}

function dependenciesOf(source) {
  const modules = analyze({ "packages/index.ts": source });
  return [...modules.get("packages/index.ts").dependencies].sort();
}

it("resolves ESM exports while retaining type-only and dynamic import edges", () => {
  const result = dependenciesOf(
    'import { plugin } from "esm-only/plugin"; import type { Model } from "./model"; export const load = () => import("./lazy");',
  );
  expect(result).toEqual(["packages/lazy.ts", "packages/model.ts"]);
});

it("includes a dynamic import whose specifier is a literal template", () => {
  expect(dependenciesOf("export const load = () => import(`./lazy.js`);")).toEqual([
    "packages/lazy.ts",
  ]);
});

it("still rejects missing imports", () => {
  expect(() => dependenciesOf('import "missing-package";')).toThrow(
    "Dependency analysis could not resolve imports:\nmissing-package",
  );
});

it("finds cycles between standalone repository tools", () => {
  const modules = analyze({
    "tooling/release/run.mjs": 'import "../consumer/check.mjs";',
    "tooling/consumer/check.mjs": 'import "../release/run.mjs";',
  });
  const cycle = findDependencyCycle(modules);
  expect(new Set(cycle)).toEqual(
    new Set(["tooling/release/run.mjs", "tooling/consumer/check.mjs"]),
  );
  expect(cycle.at(-1)).toBe(cycle[0]);
});
