import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { publishedDirectories } from "../packages.mjs";
import { releaseChannel } from "../publish.mjs";

const tooling = new URL("../", import.meta.url);

it.each([
  ["0.18.0", "latest"],
  ["0.18.0-beta.1", "beta"],
])("publishes release version %s on the %s channel", (version, channel) => {
  expect(releaseChannel(version)).toBe(channel);
});

it.each([
  ["0.18.0-1", "SemVer range"],
  ["0.18.0-x.2", "SemVer range"],
  ["0.18.0-v1.2", "SemVer range"],
  ["0.18.0-latest.1", "reserved for stable releases"],
  ["0.18.0+build", "canonical release version"],
])("rejects release version %s", (version, reason) => {
  expect(() => releaseChannel(version)).toThrow(reason);
});

it("rejects an unusable release channel before consulting Git", () => {
  using sandbox = mkdtempDisposableSync(join(tmpdir(), "dougong-release-"));
  const directory = join(sandbox.path, "tooling");
  mkdirSync(directory);
  for (const script of ["release.mjs", "publish.mjs", "packages.mjs"])
    copyFileSync(new URL(script, tooling), join(directory, script));
  symlinkSync(new URL("../node_modules", tooling), join(sandbox.path, "node_modules"), "dir");
  const result = spawnSync(process.execPath, [join(directory, "release.mjs"), "0.18.0-1"], {
    cwd: sandbox.path,
    env: { PATH: process.env.PATH, GIT_DIR: join(sandbox.path, ".git") },
    encoding: "utf8",
  });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("SemVer range");
});

it("selects only matching release packages and requires provenance before upload", () => {
  using sandbox = mkdtempDisposableSync(join(tmpdir(), "dougong-publish-"));
  const registry = "http://127.0.0.1:9/";
  const userConfig = join(sandbox.path, "user.npmrc");
  writeFileSync(userConfig, "//127.0.0.1:9/:_authToken=loopback-fixture\n");
  const { packageManager } = JSON.parse(readFileSync(new URL("../package.json", tooling), "utf8"));
  writeFileSync(
    join(sandbox.path, "package.json"),
    JSON.stringify({ private: true, packageManager }),
  );
  copyFileSync(
    new URL("../pnpm-workspace.yaml", tooling),
    join(sandbox.path, "pnpm-workspace.yaml"),
  );
  const publish = (version, dryRun = true) =>
    spawnSync(process.execPath, [fileURLToPath(new URL("publish.mjs", tooling)), version], {
      cwd: sandbox.path,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        COREPACK_ENABLE_NETWORK: "0",
        NPM_CONFIG_USERCONFIG: userConfig,
        NPM_CONFIG_GLOBALCONFIG: join(sandbox.path, "global.npmrc"),
        NPM_CONFIG_CACHE: join(sandbox.path, "cache"),
        NPM_CONFIG_REGISTRY: registry,
        NPM_CONFIG_OFFLINE: "true",
        NPM_CONFIG_FETCH_RETRIES: "0",
        NPM_CONFIG_DRY_RUN: String(dryRun),
      },
    });
  const packageName = (directory) => "dougong-release-test-" + basename(directory);
  function writeManifest(directory, version) {
    const path = join(sandbox.path, directory);
    mkdirSync(path, { recursive: true });
    writeFileSync(
      join(path, "package.json"),
      JSON.stringify({ name: packageName(directory), version, publishConfig: { registry } }),
    );
  }
  writeManifest("packages/unlisted", "0.9.0");
  const version = "0.18.0-beta.1";
  for (const directory of publishedDirectories) writeManifest(directory, version);
  const result = publish(version);
  expect(result.status).toBe(0);
  const packages = result.stdout
    .split("\n")
    .filter((line) => line.startsWith("+ "))
    .sort();
  expect(packages).toEqual(
    publishedDirectories.map((directory) => `+ ${packageName(directory)}@${version}`).sort(),
  );
  expect(result.stderr).toContain("with tag beta");
  const unsigned = publish(version, false);
  expect(unsigned.status).toBe(1);
  expect(unsigned.stderr).toContain("provenance generation not supported");
  const mismatched = publishedDirectories.at(-1);
  writeManifest(mismatched, "0.17.0");
  const mismatch = publish(version);
  expect(mismatch.status).toBe(1);
  expect(mismatch.stdout).toBe("");
  expect(mismatch.stderr).toContain(`${mismatched}/package.json declares 0.17.0`);
}, 30_000);
