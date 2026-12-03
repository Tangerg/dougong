import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import { publishedDirectories } from "../packages.mjs";
import { runtimeBaseline } from "../runtime-baseline.mjs";

const repository = fileURLToPath(new URL("../../", import.meta.url));
const documents = globSync(["README*.md", "docs/**/*.md", "packages/*/README.md"], {
  cwd: repository,
}).filter((path) =>
  readFileSync(join(repository, path), "utf8").includes("<!-- runtime-baseline:start -->"),
);
const manifests = [
  "package.json",
  ...publishedDirectories.map((path) => `${path}/package.json`),
  "examples/package.json",
];
let root;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "dougong-generation-"));
  for (const path of [
    ...manifests,
    ...documents,
    "tsconfig.base.json",
    ".prettierrc.json",
    "tooling/generate.mjs",
    "tooling/packages.mjs",
    "tooling/runtime-baseline.mjs",
    "tooling/runtime-projections.mjs",
    ...globSync(
      [
        "shared/runtime-primitives/*.ts",
        "packages/dougong/src/primitives/*.ts",
        "packages/reactive/src/*.ts",
      ],
      { cwd: repository },
    ),
  ]) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    copyFileSync(join(repository, path), join(root, path));
  }
  symlinkSync(join(repository, "node_modules"), join(root, "node_modules"), "dir");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const read = (path) => readFileSync(join(root, path), "utf8");
const write = (path, content) => writeFileSync(join(root, path), content);
function generate(...flags) {
  const result = spawnSync(process.execPath, ["tooling/generate.mjs", ...flags], {
    cwd: root,
    encoding: "utf8",
  });
  if (result.error) throw result.error;
  return result;
}

it("checks and repairs workspace paths and shipped primitives together", () => {
  expect(generate("--check").status).toBe(0);
  const primitive = "packages/reactive/src/abort.ts";
  const original = read(primitive);
  write(primitive, original + "\nexport const drift = true;\n");
  const manifestPath = "packages/dougong/package.json";
  const manifest = JSON.parse(read(manifestPath));
  delete manifest.exports["./advanced"];
  manifest.exports["./trace"] = {
    types: "./dist/entry/tracing.d.ts",
    import: "./dist/entry/tracing.js",
  };
  write(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
  const stale = generate("--check");
  expect(stale.status).toBe(1);
  expect(stale.stderr).toContain(primitive);
  expect(stale.stderr).toContain("tsconfig.base.json");
  expect(read(primitive)).toContain("export const drift");
  expect(generate().status).toBe(0);
  expect(read(primitive)).toBe(original);
  const configuration = JSON.parse(read("tsconfig.base.json"));
  expect(configuration.compilerOptions.paths["dougong/trace"]).toEqual([
    "packages/dougong/src/entry/tracing.ts",
  ]);
  expect(configuration.compilerOptions.paths).not.toHaveProperty("dougong/advanced");
  expect(generate("--check").status).toBe(0);
});

it("removes both copies of a retired primitive and restores a missing copy", () => {
  const directories = ["packages/dougong/src/primitives", "packages/reactive/src"];
  const preserved = "packages/reactive/src/local.ts";
  const restored = "packages/dougong/src/primitives/failures.ts";
  const expected = read(restored);
  write(preserved, "export const local = true;\n");
  rmSync(join(root, "shared/runtime-primitives/abort.ts"));
  rmSync(join(root, restored));
  const stale = generate("--check");
  expect(stale.status).toBe(1);
  for (const dir of directories) expect(stale.stderr).toContain(dir + "/abort.ts");
  expect(stale.stderr).toContain(restored);
  expect(generate().status).toBe(0);
  for (const dir of directories) expect(existsSync(join(root, dir, "abort.ts"))).toBe(false);
  expect(read(restored)).toBe(expected);
  expect(read(preserved)).toContain("export const local");
  expect(generate("--check").status).toBe(0);
});

it.each(["node", "browser"])("propagates a %s minimum only to its consumers", (target) => {
  expect(documents).toEqual(expect.arrayContaining(["README.md", "docs/guide/getting-started.md"]));
  const node = target === "node";
  const [browser, browserMinimum] = runtimeBaseline.browserslist[0].split(" >= ");
  const previous = node ? runtimeBaseline.nodeTestVersions[0] : browserMinimum;
  const parts = previous.split(".").map(Number);
  parts[parts.length - 1]++;
  const next = parts.join(".");
  const policy = "tooling/runtime-baseline.mjs";
  write(policy, read(policy).replace(JSON.stringify(previous), JSON.stringify(next)));
  const example = "examples/package.json";
  const exampleBefore = read(example);
  const projections = [...manifests, ...documents].filter((path) => node || path !== example);
  const stale = generate("--check");
  expect(stale.status).toBe(1);
  for (const path of projections) expect(stale.stderr).toContain(path);
  expect(stale.stderr.includes(example)).toBe(node);
  expect(generate().status).toBe(0);
  for (const path of projections) {
    const marker = node
      ? `^${next}`
      : path.endsWith(".json")
        ? `${browser} >= ${next}`
        : `${browser} ≥ ${next}`;
    expect(read(path)).toContain(marker);
  }
  expect(read(example) === exampleBefore).toBe(!node);
  expect(generate("--check").status).toBe(0);
});

it("validates document markers and refuses to overwrite unmarked sources before making changes", () => {
  const copy = "packages/dougong/src/primitives/abort.ts";
  const original = read(copy);
  write(copy, original + "// stale\n");
  const document = documents[0];
  const before = read(document);
  write(document, before.replace("<!-- runtime-baseline:start -->", ""));
  const invalid = generate();
  expect(invalid.status).toBe(1);
  expect(invalid.stderr).toContain("expected one runtime-baseline region");
  expect(read(copy)).toBe(original + "// stale\n");
  write(document, before);
  const unmarked = "packages/reactive/src/abort.ts";
  write(unmarked, "export const handmade = true;\n");
  const collision = generate();
  expect(collision.status).toBe(1);
  expect(collision.stderr).toContain(unmarked);
  expect(read(unmarked)).toContain("handmade");
  expect(read(copy)).toBe(original + "// stale\n");
});

it("rejects an unknown flag without writing", () => {
  const path = "packages/reactive/src/abort.ts";
  const stale = read(path) + "// drift\n";
  write(path, stale);
  expect(generate("--chek").status).toBe(1);
  expect(read(path)).toBe(stale);
});
