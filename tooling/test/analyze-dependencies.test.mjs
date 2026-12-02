import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

import { analyzeDependencies } from "../architecture/analyze-dependencies.mjs";

function analyze(imports) {
  const workspace = mkdtempSync(join(tmpdir(), "dougong-dependency-analysis-"));
  try {
    const files = {
      "tsconfig.base.json": JSON.stringify({
        compilerOptions: { module: "ESNext", moduleResolution: "Bundler", noLib: true, types: [] },
      }),
      "packages/index.ts": imports,
      "packages/model.ts": "export interface Model { value: string }",
      "packages/lazy.ts": "export const value = 1;",
      "node_modules/esm-only/package.json": JSON.stringify({
        name: "esm-only",
        type: "module",
        exports: { "./plugin": { import: { types: "./plugin.d.mts", default: "./plugin.mjs" } } },
      }),
      "node_modules/esm-only/plugin.d.mts": "export declare const plugin: string;",
      "node_modules/esm-only/plugin.mjs": 'export const plugin = "plugin";',
    };
    for (const [path, content] of Object.entries(files)) {
      const absolute = join(workspace, path);
      mkdirSync(join(absolute, ".."), { recursive: true });
      writeFileSync(absolute, content);
    }
    const { modules } = analyzeDependencies(workspace);
    return [...modules.get("packages/index.ts").dependencies].sort();
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
}

it("resolves ESM exports while retaining type-only and dynamic import edges", () => {
  const result = analyze(
    'import { plugin } from "esm-only/plugin"; import type { Model } from "./model"; export const load = () => import("./lazy");',
  );
  expect(result).toEqual(["packages/lazy.ts", "packages/model.ts"]);
});

it("includes a dynamic import whose specifier is a literal template", () => {
  expect(analyze("export const load = () => import(`./lazy.js`);")).toEqual(["packages/lazy.ts"]);
});

it("still rejects missing imports", () => {
  expect(() => analyze('import "missing-package";')).toThrow(
    "Dependency analysis could not resolve imports:\nmissing-package",
  );
});
