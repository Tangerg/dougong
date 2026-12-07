import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { arrangeLayerViolations, toolingSourceExtensions } from "./fixtures/layer-violations.mjs";

const guardTestTimeout = 30000;
vi.setConfig({ testTimeout: guardTestTimeout });

const repository = fileURLToPath(new URL("../../", import.meta.url));

function runGuard(arrange) {
  using sandbox = mkdtempDisposableSync(join(tmpdir(), "dougong-dependency-guard-test-"));
  const workspace = sandbox.path;
  for (const project of [
    "packages/dougong",
    "packages/platform",
    "packages/reactive",
    "examples",
  ]) {
    const directory = join(workspace, project);
    mkdirSync(directory, { recursive: true });
    cpSync(join(repository, project, "src"), join(directory, "src"), {
      recursive: true,
    });
    copyFileSync(join(repository, project, "package.json"), join(directory, "package.json"));
    const dependencies = join(repository, project, "node_modules");
    if (existsSync(dependencies)) {
      symlinkSync(dependencies, join(directory, "node_modules"), "dir");
    }
  }
  mkdirSync(join(workspace, "engineering"));
  const map = "engineering/module-dependencies.md";
  copyFileSync(join(repository, map), join(workspace, map));
  copyFileSync(join(repository, "package.json"), join(workspace, "package.json"));
  const configuration = JSON.parse(readFileSync(join(repository, "tsconfig.base.json"), "utf8"));
  // Fixtures exercise workspace symbols and Node's global require. The workspace typecheck uses the full runtime libraries.
  delete configuration.compilerOptions.lib;
  configuration.compilerOptions.noLib = true;
  configuration.compilerOptions.types = ["node"];
  writeFileSync(join(workspace, "tsconfig.base.json"), JSON.stringify(configuration));
  symlinkSync(join(repository, "node_modules"), join(workspace, "node_modules"), "dir");
  arrange(workspace);
  const result = spawnSync(
    process.execPath,
    [join(repository, "tooling", "architecture", "check-architecture.mjs")],
    {
      cwd: workspace,
      encoding: "utf8",
      timeout: guardTestTimeout,
    },
  );
  if (result.error) throw result.error;
  return { ...result, output: result.stdout + result.stderr };
}

// One compiler graph carries every planted violation next to its legal lookalikes.
describe("architecture violations", () => {
  let output;

  beforeAll(() => {
    const result = runGuard((workspace) => {
      arrangeLayerViolations(workspace);
      appendFileSync(
        join(workspace, "packages/dougong/src/contracts/contracts.ts"),
        '\nimport "./missing-dependency";\n',
      );
      appendFileSync(
        join(workspace, "packages/dougong/src/events/event-hub.ts"),
        '\nimport "../primitives/failures.js";\n',
      );
      const reactive = join(workspace, "packages/reactive/src");
      writeFileSync(
        join(reactive, "cycle-a.ts"),
        "export const load = () => import(`./cycle-b.mjs`);\n",
      );
      writeFileSync(join(reactive, "cycle-b.mjs"), 'import "./cycle-a.js";\nexport const b = 1;\n');
    });
    if (result.status !== 1)
      throw new Error(
        `Expected the guard to reject the fixture (status ${result.status}):\n${result.output}`,
      );
    output = result.output;
  }, guardTestTimeout);

  it("reports no unmodified repository source", () => {
    const reported = output
      .split("\n")
      .filter((line) => line.startsWith("  "))
      .map((line) => line.trim().split(":")[0])
      .filter((file) => existsSync(join(repository, file)));
    expect(new Set(reported)).toEqual(
      new Set([
        "packages/dougong/src/contracts/contracts.ts",
        "engineering/module-dependencies.md",
      ]),
    );
  });

  it("reports an unresolved import without hiding the other violations", () => {
    expect(output).toContain(
      "packages/dougong/src/contracts/contracts.ts: unresolved import './missing-dependency'",
    );
  });

  it("rejects a dependency cycle across TypeScript and JavaScript", () => {
    const cycle = output.split("\n").find((line) => line.includes("circular dependency"));
    expect(cycle).toContain("cycle-a.ts");
    expect(cycle).toContain("cycle-b.mjs");
  });

  it("requires the dependency map to record a newly used permitted direction", () => {
    const map = output.split("\n").find((line) => line.includes("--write-map"));
    expect(map).toContain("`dougong/events`");
    expect(output).not.toContain("event-hub.ts:");
  });

  it("rejects an actual upward layer dependency", () => {
    expect(output).toContain(
      "contracts/direction-probe.ts: [direction.module] forbidden responsibility direction contracts -> execution",
    );
  });

  it("checks the direction of a dynamic import with a literal template", () => {
    expect(output).toContain(
      "contracts/template-probe.ts: [direction.module] forbidden responsibility direction contracts -> execution",
    );
  });

  it("rejects Core depending on a higher package", () => {
    expect(output).toContain(
      "contracts/direction-probe.ts: [direction.package] forbidden package direction dougong -> platform",
    );
  });

  it("requires new implementation directories to declare a responsibility", () => {
    expect(output).toContain(
      "unowned/registry.ts: [ownership.module] module 'unowned' has no declared responsibility",
    );
  });

  it("accepts a new named re-export entrypoint declared in the manifest", () => {
    expect(output).not.toContain("packages/dougong/src/inspect.ts:");
    expect(output).not.toContain("valid-entry.ts:");
  });

  it("rejects implementation code in a public entrypoint nested under a responsibility", () => {
    expect(output).toContain("composition/inspect.ts:1: [exports.public]");
  });

  it("rejects a public specifier routed to a private implementation", () => {
    expect(output).toContain(
      "routed-entry.ts:1: [exports.public] public entrypoint 'dougong/routed' must resolve to packages/dougong/src/inspect.ts, found packages/dougong/src/execution/engine.ts",
    );
  });

  it("follows actual Contract factory symbols, including ESM aliases, without treating a shadow as a declaration", () => {
    expect(output).toContain(
      "ownership-probe.ts:6: [contracts.owner] fixed Contract ID 'probe/duplicate'",
    );
    expect(output).not.toContain("fixed Contract ID 'probe/shadow'");
  });

  it("keeps fixed Contract ownership across source files and factory kinds", () => {
    expect(
      output.match(/\[contracts\.owner\] fixed Contract ID 'probe\/across-files'/g),
    ).toHaveLength(1);
  });

  it("requires runtime import extensions and readonly Port callbacks", () => {
    expect(output).toContain("policy-probe.ts:1: [modules.esm]");
    expect(output.match(/policy-probe\.ts:2: \[callbacks\.readonly\]/g)).toHaveLength(1);
  });

  it("checks compiler directives in source and tooling while allowing their names as data", () => {
    for (const path of ["ignored.ts", "expected.ts", "unchecked.mjs"])
      expect(output).toContain(path + ": [types.suppressions]");
    expect(output).not.toContain("tooling/commands/example.mjs:");
    expect(output).not.toContain("packages/reactive/src/directive-data.ts:");
    expect(output).not.toContain("public-api.types.ts: [types.suppressions]");
  });

  it("checks import types, re-exports and dynamic imports against the same package boundaries", () => {
    expect(output).toContain("access-probe.ts:1: [exports.public]");
    expect(output).toContain("access-probe.ts:2: [exports.public]");
    expect(output.match(/access-probe\.ts:\d+: \[exports\.public\]/g)).toHaveLength(2);
  });

  it("checks the defining Lifetime constructor, production source roots and readonly callback types", () => {
    expect(output).toContain("owner-probe.ts:3: [lifetime.owner]");
    expect(output.match(/owner-probe\.ts:\d+: \[lifetime\.owner\]/g)).toHaveLength(1);
    expect(output).toContain("owner-probe.ts:6: [ownership.module]");
    expect(output).toContain("owner-probe.ts:8: [callbacks.readonly]");
  });

  it("checks project-authored names without treating data and foreign keys as declarations", () => {
    const violations = output.split("\n").filter((line) => line.includes("names.ts:"));
    expect(violations).toHaveLength(5);
    for (const [line, name] of [
      [1, "deps"],
      [2, "#cachedDeps"],
      [3, "ctx"],
      [5, "shutdownTimeoutMs"],
      [6, "fn"],
    ])
      expect(output).toContain(`names.ts:${line}: [vocabulary.current] Declaration '${name}'`);
  });

  it.each(toolingSourceExtensions)("checks tooling declarations in .%s files", (extension) => {
    expect(output).toContain(
      `tooling/commands/arguments.${extension}:1: [vocabulary.current] Declaration 'args'`,
    );
  });

  it("keeps aliases owned by the project even when the original API name belongs to a dependency", () => {
    for (const [line, name] of [
      [1, "args"],
      [2, "cfg"],
      [3, "config"],
      [5, "opts"],
      [6, "args"],
    ])
      expect(output).toContain(
        `tooling/commands/aliases.mjs:${line}: [vocabulary.current] Declaration '${name}'`,
      );
    expect(output).not.toContain("tooling/commands/aliases.mjs:4:");
  });

  it("does not exempt relative imports, project package imports or package-local imports", () => {
    for (const [line, name] of [
      [1, "args"],
      [2, "config"],
      [3, "args"],
      [4, "deps"],
    ])
      expect(output).toContain(
        `tooling/commands/project-imports.mts:${line}: [vocabulary.current] Declaration '${name}'`,
      );
  });

  it("continues rejecting retired domain vocabulary in runtime declarations and re-exports", () => {
    for (const filename of ["retired.ts", "retired-owner.ts"])
      expect(output).toContain(
        `packages/reactive/src/${filename}:1: [vocabulary.current] retired vocabulary 'Runtime'`,
      );
  });

  it("preserves foreign API names, tool-defined keys and unrelated tooling concepts", () => {
    expect(output).not.toContain("tooling/commands/foreign.");
    expect(output).not.toContain("tooling/test/fixtures/vocabulary.mjs");
  });
});
