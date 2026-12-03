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

it.each([
  ["vitest.config.ts", "lint-staged.config.mjs", "./lint-staged.config.mjs", "./vitest.config.js"],
  [
    "docs/.vitepress/config.mts",
    "docs/.vitepress/theme/index.ts",
    "./theme/index",
    "../config.mjs",
  ],
])("finds independent configuration cycles rooted at %s", (first, second, toSecond, toFirst) => {
  const modules = analyze({
    [first]: `import "${toSecond}";`,
    [second]: `import "${toFirst}";`,
    "docs/.vitepress/dist/bundled.js": 'import "./generated-output";',
  });
  expect(new Set(findDependencyCycle(modules))).toEqual(new Set([first, second]));
});

it("checks local theme assets without treating them as source modules", () => {
  const theme = "docs/.vitepress/theme/index.ts";
  const stylesheet = "docs/.vitepress/theme/style.css";
  const imports = { [theme]: 'import "./style.css";' };
  const modules = analyze({ ...imports, [stylesheet]: "body {}" });
  expect(modules.get(theme).imports[0].target).toBe(stylesheet);
  expect(modules.get(theme).dependencies.size).toBe(0);
  expect(() => analyze(imports)).toThrow("./style.css");
});
