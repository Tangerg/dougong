import { execFileSync } from 'node:child_process';
import { parse, validRange } from 'semver';
import { publishedDirectories, readManifest } from './packages.mjs';

const stableChannel = 'latest';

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
    const { name, version: actual } = readManifest(directory);
    if (actual !== version) throw new Error(`${name} declares ${actual}, expected ${version}`);
    return `--filter=./${directory}`;
  });
  execFileSync(
    'pnpm',
    [
      ...filters,
      'publish',
      '--recursive',
      '--access=public',
      '--no-git-checks',
      '--provenance',
      `--tag=${channel}`,
    ],
    { stdio: 'inherit' },
  );
}
