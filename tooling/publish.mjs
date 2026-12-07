import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { parse, validRange } from "semver";
import { publishedDirectories } from "./packages.mjs";

const stableChannel = "latest";

export function releaseChannel(version) {
  const parsed = parse(version);
  if (!parsed || parsed.version !== version)
    throw new Error(`Expected a canonical release version, received '${version}'`);
  const [identifier] = parsed.prerelease;
  if (identifier === undefined) return stableChannel;

  const channel = String(identifier);
  if (channel === stableChannel)
    throw new Error(`The ${stableChannel} channel is reserved for stable releases`);
  if (validRange(channel) !== null)
    throw new Error(`npm rejects prerelease channel '${channel}' because it is a SemVer range`);
  return channel;
}

if (import.meta.main) {
  const version = process.argv[2];
  const channel = releaseChannel(version);
  const filters = publishedDirectories.map((directory) => {
    const path = `${directory}/package.json`;
    const actual = JSON.parse(readFileSync(path, "utf8")).version;
    if (actual !== version) throw new Error(`${path} declares ${actual}, expected ${version}`);
    return `--filter=./${directory}`;
  });
  // Recursive pnpm rebuilds npm's arguments for each tarball. npm reads provenance from its environment.
  execFileSync(
    "pnpm",
    [
      ...filters,
      "publish",
      "--recursive",
      "--access=public",
      "--no-git-checks",
      `--tag=${channel}`,
    ],
    {
      stdio: "inherit",
      env: { ...process.env, NPM_CONFIG_PROVENANCE: "true" },
    },
  );
}
