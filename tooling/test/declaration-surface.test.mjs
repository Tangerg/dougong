import { mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { beforeAll, expect, it, vi } from "vitest";
import { inspectDeclarations } from "../architecture/declaration-surface.mjs";

// Declaration analysis creates a real TypeScript program, so independent packages share one.
vi.setConfig({ testTimeout: 30000 });

const packages = {
  barrel: {
    entries: ["index.d.ts", "middle.d.ts"],
    files: {
      "module.d.ts": "export declare class Visible {}\nexport declare class Hidden {}",
      "middle.d.ts": 'export type { Hidden as Model } from "./module.js";',
      "index.d.ts": 'export { Visible } from "./module.js"; export * from "./middle.js";',
    },
  },
  extensionless: {
    entries: ["index.d.ts"],
    files: {
      "model.d.ts": "export interface Model {}",
      "index.d.ts": 'export * from "./model";',
    },
  },
  unreachable: {
    entries: ["index.d.ts"],
    files: {
      "index.d.ts": "export declare const answer: number;",
      "private.d.cts": "export declare const unchecked: any;",
    },
  },
  browser: {
    entries: ["index.d.ts"],
    files: { "index.d.ts": "export declare const timer: NodeJS.Timeout;" },
  },
};

let surfaces;
const failures = {};

beforeAll(() => {
  using sandbox = mkdtempDisposableSync(join(tmpdir(), "dougong-surface-"));
  const entries = new Map();
  const files = [];
  for (const [name, { entries: entryNames, files: sources }] of Object.entries(packages)) {
    const directory = join(sandbox.path, name);
    mkdirSync(directory);
    writeFileSync(join(directory, "package.json"), '{"type":"module"}');
    for (const [file, content] of Object.entries(sources)) {
      writeFileSync(join(directory, file), content);
      files.push(join(directory, file));
    }
    for (const entry of entryNames) entries.set(`${name}/${entry}`, join(directory, entry));
  }
  const result = inspectDeclarations(entries, files);
  surfaces = result.surfaces;
  for (const name of Object.keys(packages))
    failures[name] = result.failures.filter((failure) => failure.includes(`/${name}/`));
});

it("distinguishes a class constructor from a type-only re-export through an intermediate barrel", () => {
  expect(surfaces.get("barrel/index.d.ts")).toEqual({ values: ["Visible"], types: ["Model"] });
  expect(surfaces.get("barrel/middle.d.ts")).toEqual({ values: [], types: ["Model"] });
  expect(failures.barrel).toEqual([]);
});

it("does not count an extensionless re-export as part of a shipped ESM declaration", () => {
  expect(surfaces.get("extensionless/index.d.ts")).toEqual({ values: [], types: [] });
  expect(failures.extensionless).toEqual([expect.stringContaining("TS2834")]);
});

it("checks declarations shipped outside the public entrypoint graph", () => {
  expect(failures.unreachable).toEqual([
    expect.stringContaining("private.d.cts:1: declaration surface contains an any type"),
  ]);
});

it("checks browser declarations without ambient types from workspace tooling", () => {
  expect(failures.browser).toEqual([expect.stringContaining("Cannot find namespace 'NodeJS'")]);
});
