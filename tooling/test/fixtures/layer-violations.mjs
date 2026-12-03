import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const toolingSourceExtensions = ["js", "mjs", "cjs", "jsx", "ts", "mts", "cts", "tsx"];

const validTooling = {
  "tooling/commands/foreign.mjs": [
    'import { parseArgs } from "node:util";',
    'import { defineConfig } from "vite";',
    'const parsed = parseArgs({ args: [], options: { config: { type: "string" } } });',
    "export const configuration = defineConfig({ build: { outDir: parsed.values.config } });",
    'export { parseArgs } from "node:util";',
    'export { loadConfigFromFile } from "vite";',
    'export const commandArguments = ["Runtime", "Extension", "args"];',
    'const extension = ".mjs";',
    'export const filename = "command" + extension;',
  ],
  "tooling/commands/foreign.mts": [
    'import type { UserConfig } from "vite";',
    'import { parseArgs as parseArguments } from "node:util";',
    'export const configuration: UserConfig = { build: { outDir: "dist" } };',
    "export const parsed = parseArguments({ args: [] });",
  ],
  "tooling/test/fixtures/vocabulary.mjs": ["export const args = [];", "export class Runtime {}"],
};

// Distinct files let one compiler graph exercise independent violations and their legal lookalikes.
const files = {
  "packages/dougong/src/contracts/direction-probe.ts": [
    'import "../execution/host.js";',
    'import "@dougongjs/platform";',
  ],
  "packages/dougong/src/contracts/template-probe.ts": [
    "export const load = () => import(`../execution/host.js`);",
  ],
  "packages/dougong/src/unowned/registry.ts": ["export const value = 1;"],
  "packages/dougong/src/inspect.ts": ['export { definePlugin } from "./composition/plugin.js";'],
  "packages/dougong/src/composition/inspect.ts": ["export const version = 1;"],
  "packages/platform/src/activation/valid-entry.ts": [
    'export { definePlugin } from "dougong/inspect";',
  ],
  "packages/platform/src/activation/routed-entry.ts": ['export { Engine } from "dougong/routed";'],
  "packages/dougong/src/composition/ownership-probe.ts": [
    'import { service as declare } from "../contracts/contracts.js";',
    'import * as contract from "../contracts/contracts.js";',
    'export const first = declare("probe/duplicate");',
    "const emit = contract.event;",
    'const ids = { conflict: "probe/duplicate" } as const;',
    "export const second = emit(ids.conflict);",
    'export function unrelated(declare: (id: string) => string) { return declare("probe/shadow"); }',
    'export const actual = declare("probe/shadow");',
  ],
  "packages/dougong/src/composition/first-contract.ts": [
    'import { service } from "../contracts/contracts.js";',
    'export const first = service("probe/across-files");',
  ],
  "packages/dougong/src/composition/second-contract.ts": [
    'import { event } from "../contracts/contracts.js";',
    'export const second = event("probe/across-files");',
  ],
  "packages/dougong/src/composition/policy-probe.ts": [
    'import "../contracts/contracts";',
    "export type UnknownInput = any;",
    "interface PolicyPort { notify(): void; readonly receive: () => void }",
    'console.info("unscoped");',
    "Date.now();",
    "performance.now();",
    "Math.random();",
  ],
  "packages/platform/src/activation/access-probe.ts": [
    'export type Hidden = import("../../../dougong/src/execution/engine.js").Engine;',
    'export { Engine } from "../../../dougong/src/execution/engine.js";',
    'export const load = () => import("fs");',
  ],
  "packages/dougong/src/contracts/test/portable.ts": ['import "node:fs";'],
  "packages/dougong/test/helper.ts": ["export type Helper = string;"],
  "packages/dougong/test/type-placement-probe.ts": [
    'import { expectTypeOf } from "vitest";',
    "expectTypeOf(1).toBeNumber();",
  ],
  "packages/dougong/test/public-api.types.ts": [
    'import { expectTypeOf } from "vitest";',
    "expectTypeOf(1).toBeNumber();",
    "// @ts-expect-error intentional type assertion",
    "const value: number = false;",
  ],
  "packages/reactive/src/ignored.ts": ["/* @ts-ignore */", "export const value: number = false;"],
  "packages/reactive/src/directive-data.ts": ['export const message = "@ts-ignore";'],
  "packages/reactive/src/expected.ts": [
    "// @ts-expect-error invalid location",
    "export const value: number = false;",
  ],
  "tooling/commands/unchecked.mjs": ["// @ts-nocheck", "export const value = 0;"],
  "tooling/commands/example.mjs": [
    'export const directives = ["@ts-ignore", "@ts-nocheck", "@ts-expect-error"];',
  ],
  "examples/src/ambient-policy.ts": [
    'export { readFile } from "node:fs";',
    "console.info(Date.now(), performance.now(), Math.random());",
  ],
  "packages/dougong/src/composition/owner-probe.ts": [
    'import { Lifetime as Scope } from "../lifetime/lifetime.js";',
    "const Alias = Scope;",
    'export const invalid = () => new Alias({ label: "orphan" });',
    "class Lifetime {}",
    "export const unrelated = new Lifetime();",
    'export type TestHelper = import("../../test/helper.js").Helper;',
    "type Notify = () => void;",
    "interface ProbePort { notify?: Notify; readonly receive: Notify; count: number }",
  ],
  "packages/reactive/src/source.mts": [
    'export { readFile as read } from "node:fs";',
    'import "./portable-probe.mjs";',
  ],
  "packages/reactive/src/portable-probe.mjs": ['import "node:path";'],
  "packages/reactive/src/common.cts": [
    'import fs = require("node:fs");',
    'const path = require("node:path");',
    "export const read = fs.readFile;",
    "export const separator = path.sep;",
    'export function local(require: (id: string) => string) { return require("node:os"); }',
  ],
  "packages/reactive/src/names.ts": [
    'export interface Options { readonly ["deps"]: string }',
    "export class Owner { #cachedDeps = 0 }",
    "export function read(ctx: Record<string, string>) {",
    "  const { deps: dependencies } = ctx;",
    "  const shutdownTimeoutMs = 5;",
    "  const fn = () => ctx.fn;",
    '  return [ctx.deps, dependencies, "deps", fn(), import.meta.url, ctx.config, ctx.publishConfig, shutdownTimeoutMs];',
    "}",
  ],
  "packages/reactive/src/retired.ts": ['export { Runtime } from "./retired-owner.js";'],
  "packages/reactive/src/retired-owner.ts": ["export class Runtime {}"],
  "tooling/commands/aliases.mjs": [
    'import { parseArgs as args } from "node:util";',
    'import * as cfg from "node:util";',
    'import config from "node:fs";',
    'import { args as commandArguments } from "./arguments.mjs";',
    'export { parseArgs as opts } from "node:util";',
    'export { args } from "./arguments.mjs";',
  ],
  "tooling/commands/project-imports.mts": [
    'import { args } from "./arguments.mjs";',
    'import { config } from "dougong";',
    'export { args } from "dougong/advanced";',
    'import { deps } from "#project";',
  ],
};

function writeSources(workspace, sources) {
  for (const [relativePath, lines] of Object.entries(sources)) {
    const file = join(workspace, relativePath);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, lines.join("\n") + "\n");
  }
}

export function arrangeValidToolingVocabulary(workspace) {
  writeSources(workspace, validTooling);
}

export function arrangeLayerViolations(workspace) {
  writeSources(workspace, files);
  arrangeValidToolingVocabulary(workspace);
  const manifestFile = join(workspace, "packages/dougong/package.json");
  const manifest = JSON.parse(readFileSync(manifestFile, "utf8"));
  for (const [subpath, output] of [
    ["./inspect", "./dist/inspect"],
    ["./implementation", "./dist/composition/inspect"],
    ["./routed", "./dist/inspect"],
  ])
    manifest.exports[subpath] = { types: `${output}.d.ts`, import: `${output}.js` };
  writeFileSync(manifestFile, JSON.stringify(manifest));
  const configurationFile = join(workspace, "tsconfig.base.json");
  const configuration = JSON.parse(readFileSync(configurationFile, "utf8"));
  Object.assign(configuration.compilerOptions.paths, {
    "dougong/inspect": ["packages/dougong/src/inspect.ts"],
    "dougong/routed": ["packages/dougong/src/execution/engine.ts"],
    "#project": ["tooling/commands/arguments.mts"],
  });
  writeFileSync(configurationFile, JSON.stringify(configuration));
  for (const extension of toolingSourceExtensions)
    writeFileSync(
      join(workspace, `tooling/commands/arguments.${extension}`),
      "export const args = [];\n",
    );
  const reactive = join(workspace, "packages/reactive");
  appendFileSync(
    join(reactive, "src/index.ts"),
    '\nexport { read } from "./source.mjs";\nexport { separator } from "./common.cjs";\n',
  );
}
