#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gt } from 'semver';
import workspace from '../package.json' with { type: 'json' };
import { publishedDirectories, readManifest } from './packages.mjs';
import { releaseChannel } from './publish.mjs';

// Releases are tagged here and published by .github/workflows/release.yml from the pushed tag.
process.chdir(fileURLToPath(new URL('../', import.meta.url)));
const [version, ...extra] = process.argv.slice(2);
if (!version || extra.length)
  throw new Error('Usage: pnpm release <version>, for example pnpm release 0.17.0');
releaseChannel(version);

const git = (...parameters) => execFileSync('git', parameters, { encoding: 'utf8' }).trim();
const run = (command, ...parameters) => execFileSync(command, parameters, { stdio: 'inherit' });
const tag = `v${version}`;

if (git('branch', '--show-current') !== 'main') throw new Error('Release from the main branch');
if (git('status', '--porcelain')) throw new Error('Commit or stash local changes first');
run('git', 'fetch', '--tags', 'origin', 'main');
if (git('rev-parse', 'HEAD') !== git('rev-parse', 'origin/main'))
  throw new Error('Local main must match origin/main');
if (git('tag', '--list', tag)) throw new Error(`${tag} already exists`);
for (const directory of publishedDirectories) {
  const { name, version: current } = readManifest(directory);
  if (!gt(version, current)) throw new Error(`${version} must be greater than ${name} ${current}`);
}

run('pnpm', 'check');
for (const directory of publishedDirectories) {
  // The workspace runs its checks on the releases of Node.js that the packages support.
  const manifest = { ...readManifest(directory), version, engines: workspace.engines };
  writeFileSync(`${directory}/package.json`, `${JSON.stringify(manifest, null, 2)}\n`);
}
run('git', 'commit', '--message', `chore: release ${version}`, '--', ...publishedDirectories);
run('git', 'tag', '--annotate', tag, '--message', tag);
run('git', 'push', '--atomic', 'origin', 'main', tag);
