import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it, vi } from "vitest";
import { inspectDeclarations } from "../architecture/declaration-surface.mjs";

// Declaration analysis creates a real TypeScript program, like the dependency guard tests.
vi.setConfig({ testTimeout: 30000 });

function inspect(files, entryNames = ["index.d.ts"]) {
  const directory = mkdtempSync(join(tmpdir(), "dougong-surface-"));
  try {
    writeFileSync(join(directory, "package.json"), '{"type":"module"}');
    for (const [name, content] of Object.entries(files))
      writeFileSync(join(directory, name), content);
    return inspectDeclarations(
      new Map(entryNames.map((name) => [name, join(directory, name)])),
      Object.keys(files).map((name) => join(directory, name)),
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

it("distinguishes a class constructor from a type-only re-export through an intermediate barrel", () => {
  const { surfaces, failures } = inspect(
    {
      "module.d.ts": "export declare class Visible {}\nexport declare class Hidden {}",
      "middle.d.ts": 'export type { Hidden as Model } from "./module.js";',
      "index.d.ts": 'export { Visible } from "./module.js"; export * from "./middle.js";',
    },
    ["index.d.ts", "middle.d.ts"],
  );
  expect(surfaces.get("index.d.ts")).toEqual({ values: ["Visible"], types: ["Model"] });
  expect(surfaces.get("middle.d.ts")).toEqual({ values: [], types: ["Model"] });
  expect(failures).toEqual([]);
});

it("does not count an extensionless re-export as part of a shipped ESM declaration", () => {
  const { surfaces, failures } = inspect({
    "model.d.ts": "export interface Model {}",
    "index.d.ts": 'export * from "./model";',
  });
  expect(surfaces.get("index.d.ts")).toEqual({ values: [], types: [] });
  expect(failures).toEqual([expect.stringContaining("TS2834")]);
});

it("checks declarations shipped outside the public entrypoint graph", () => {
  const { failures } = inspect({
    "index.d.ts": "export declare const answer: number;",
    "private.d.cts": "export declare const unchecked: any;",
  });
  expect(failures).toEqual([
    expect.stringContaining("private.d.cts:1: declaration surface contains an any type"),
  ]);
});

it("checks browser declarations without ambient types from workspace tooling", () => {
  const { failures } = inspect({
    "index.d.ts": "export declare const timer: NodeJS.Timeout;",
  });
  expect(failures).toEqual([expect.stringContaining("Cannot find namespace 'NodeJS'")]);
});
