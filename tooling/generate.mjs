import { existsSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { format, resolveConfig } from "prettier";
import { validRange } from "semver";
import workspace from "../package.json" with { type: "json" };
import {
  publishedDirectories,
  supportedBrowsers,
  workspaceSourceEntrypoints,
} from "./packages.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const flags = process.argv.slice(2);
if (flags.length > 1 || (flags.length && flags[0] !== "--check")) {
  throw new Error("Usage: pnpm generate [--check]");
}

// Validate every source before updating any generated copy.
const node = workspace.engines?.node;
if (!node || validRange(node) === null)
  throw new Error("Expected a Node range in package.json engines.node");
const changes = primitiveChanges();
for (const directory of publishedDirectories) {
  await projectJson(`${directory}/package.json`, (manifest) => {
    manifest.engines = { ...manifest.engines, node };
  });
}
await projectJson("tsconfig.base.json", ({ compilerOptions }) => {
  compilerOptions.paths = Object.fromEntries(
    [...workspaceSourceEntrypoints(root)].map(([specifier, source]) => [
      specifier,
      [`./${source}`],
    ]),
  );
});

const runtimePath = "engineering/runtimes.md";
const runtimes = [
  "<!-- Generated from package.json by pnpm generate. -->",
  "",
  `- Node.js \`${node}\``,
  ...supportedBrowsers().map(({ browser, minimum }) => `- ${browser} ≥ ${minimum}`),
  "",
].join("\n");
const runtimeFile = join(root, runtimePath);
if (!existsSync(runtimeFile) || readFileSync(runtimeFile, "utf8") !== runtimes) {
  changes.push({ path: runtimePath, generated: runtimes });
}

if (flags[0] === "--check") {
  if (changes.length) {
    console.error(
      "Generated files are stale. Run pnpm generate.\n" +
        changes.map(({ path }) => path).join("\n"),
    );
    process.exitCode = 1;
  }
} else {
  for (const { path, generated } of changes) {
    const target = join(root, path);
    if (generated === undefined) unlinkSync(target);
    else writeFileSync(target, generated);
  }
}

async function projectJson(path, project) {
  const filepath = join(root, path);
  const data = JSON.parse(readFileSync(filepath, "utf8"));
  const current = JSON.stringify(data);
  project(data);
  const projected = JSON.stringify(data);
  if (current === projected) return;
  const generated = await format(projected, { ...(await resolveConfig(filepath)), filepath });
  changes.push({ path, generated });
}

function primitiveChanges() {
  const changes = [];
  const sources = new Map(
    readdirSync(join(root, "shared/runtime-primitives"))
      .filter((name) => name.endsWith(".ts"))
      .map((name) => [name, readFileSync(join(root, "shared/runtime-primitives", name), "utf8")]),
  );
  // Each independent package ships its own copy. The source marker identifies the files we own.
  for (const directory of ["packages/dougong/src/primitives", "packages/reactive/src"]) {
    const existing = new Set(
      readdirSync(join(root, directory)).filter((name) => name.endsWith(".ts")),
    );
    for (const filename of new Set([...sources.keys(), ...existing])) {
      const path = `${directory}/${filename}`;
      const current = existing.has(filename) ? readFileSync(join(root, path), "utf8") : undefined;
      const source = sources.get(filename);
      const marker = `// Generated from shared/runtime-primitives/${filename}.`;
      if (current !== undefined && current.split(/\r?\n/, 1)[0] !== marker) {
        if (source !== undefined) throw new Error(`Cannot generate over an unmarked file: ${path}`);
        continue;
      }
      const generated = source === undefined ? undefined : `${marker}\n${source}`;
      if (current !== generated) changes.push({ path, generated });
    }
  }
  return changes;
}
