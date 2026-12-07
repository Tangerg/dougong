#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { extract } from "tar";
import { build } from "vite";
import { packageEntrypoints, publishedDirectories } from "../packages.mjs";
import { runtimeBaseline } from "../runtime-baseline.mjs";
import { installConsumerDependencies } from "./install-dependencies.mjs";
import { verifyBrowserBundle } from "./browser-runner.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
// Bundlers report resolved module paths; a symlinked temporary root (macOS /var) would never match.
const workspace = realpathSync(mkdtempSync(join(tmpdir(), "dougong-packed-consumer-")));
const modules = join(workspace, "node_modules");
const localPaths = [realpathSync(root), realpathSync(homedir())];

// Installs what npm would receive, so a missing file or leaked workspace path fails here.
function installPackedPackage(source) {
  const manifest = JSON.parse(readFileSync(join(source, "package.json"), "utf8"));
  const archives = join(workspace, "archives", basename(source));
  mkdirSync(archives, { recursive: true });
  execFileSync("pnpm", ["pack", "--pack-destination", archives], { cwd: source, stdio: "pipe" });
  const target = join(modules, manifest.name);
  mkdirSync(target, { recursive: true });
  for (const archive of globSync("*.tgz", { cwd: archives }))
    extract({ file: join(archives, archive), cwd: target, strip: 1, sync: true });
  for (const file of [
    "README.md",
    "LICENSE",
    ...packageEntrypoints(manifest).flatMap(({ types, module }) => [module, types]),
  ])
    if (!existsSync(join(target, file)))
      throw new Error(`${manifest.name}: tarball is missing ${file}`);
  for (const file of ["package.json", ...globSync("dist/**/*.{js,d.ts}", { cwd: target })]) {
    const contents = readFileSync(join(target, file), "utf8");
    for (const forbidden of ["@dougong/", "workspace:", "src/index.ts", ...localPaths])
      if (contents.includes(forbidden))
        throw new Error(`${manifest.name}: ${file} contains '${forbidden}'`);
  }
  return target;
}

try {
  mkdirSync(modules);
  const packed = new Map(
    publishedDirectories.map((directory) => {
      const source = resolve(root, directory);
      return [source, installPackedPackage(source)];
    }),
  );
  installConsumerDependencies(packed, join(workspace, "dependencies"));
  // An actual second installed copy gives a different module-local dependency collector.
  cpSync(join(modules, "@dougongjs/reactive"), join(modules, "@fixture/reactive-copy"), {
    recursive: true,
  });
  for (const fixture of [
    "application.mts",
    "browser.mts",
    "observation-boundary.mts",
    "fallback-disposal.mjs",
    "mask-native-disposal.mjs",
    "tsconfig.json",
  ])
    cpSync(new URL(fixture, import.meta.url), join(workspace, fixture));
  writeFileSync(
    join(workspace, "package.json"),
    JSON.stringify({ name: "isolated-consumer", private: true, type: "module" }),
  );
  execFileSync(
    process.execPath,
    [resolve(root, "node_modules/typescript/bin/tsc"), "-p", workspace],
    { cwd: workspace, stdio: "inherit" },
  );
  for (const fixture of ["output/application.mjs", "fallback-disposal.mjs"]) {
    execFileSync(process.execPath, [join(workspace, fixture)], {
      cwd: workspace,
      stdio: "inherit",
    });
  }
  // Compile the packed files as a browser consumer.
  const browser = await build({
    configFile: false,
    root: workspace,
    logLevel: "silent",
    build: {
      target: runtimeBaseline.buildTargets,
      write: false,
      lib: { entry: join(workspace, "browser.mts"), formats: ["es"] },
    },
  });
  const output = (Array.isArray(browser) ? browser : [browser]).flatMap((result) => result.output);
  const bundledModules = output
    .filter((file) => file.type === "chunk")
    .flatMap((chunk) => Object.keys(chunk.modules));
  if (bundledModules.some((id) => id.includes("__vite-browser-external")))
    throw new Error("Browser consumer includes a Node-only module");
  await verifyBrowserBundle(output);
} finally {
  rmSync(workspace, { recursive: true, force: true });
}
