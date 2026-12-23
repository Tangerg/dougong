#!/usr/bin/env node

// The tests run the source. This installs what npm would receive into an application of its own, so
// a missing file or a declaration that does not compile fails here.
import { execFileSync } from 'node:child_process';
import { cpSync, globSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import workspace from '../../package.json' with { type: 'json' };
import { publishedDirectories, readManifest } from '../packages.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const application = mkdtempSync(join(tmpdir(), 'dougong-consumer-'));
const run = (command, ...parameters) =>
  execFileSync(command, parameters, { cwd: application, stdio: 'inherit' });
const compile = (...options) =>
  run(process.execPath, join(root, 'node_modules/typescript/bin/tsc'), ...options);

try {
  const packages = {};
  for (const directory of publishedDirectories) {
    const { name } = readManifest(directory);
    const destination = join(application, directory);
    execFileSync('pnpm', ['pack', '--pack-destination', destination], {
      cwd: join(root, directory),
      stdio: 'pipe',
    });
    const [file] = globSync('*.tgz', { cwd: destination });
    packages[name] = `file:${join(destination, file)}`;
  }
  const { packageManager } = workspace;
  const manifest = { private: true, type: 'module', packageManager, dependencies: packages };
  writeFileSync(join(application, 'package.json'), JSON.stringify(manifest));
  // The packages find each other here instead of in the registry.
  writeFileSync(
    join(application, 'pnpm-workspace.yaml'),
    `overrides: ${JSON.stringify(packages)}\n`,
  );
  run('pnpm', 'install', '--prefer-offline', '--silent');

  for (const file of ['application.mts', 'webkit.mjs', 'tsconfig.json'])
    cpSync(new URL(file, import.meta.url), join(application, file));
  const nodeTypes = ['--typeRoots', join(root, 'node_modules/@types'), '--types', 'node'];
  compile('--noEmit', '--lib', 'ES2024', ...nodeTypes);
  compile('--noEmit', '--module', 'ESNext', '--moduleResolution', 'Bundler');
  compile();
  run(process.execPath, 'application.mjs');
  run(process.execPath, 'webkit.mjs');
} finally {
  rmSync(application, { recursive: true, force: true });
}
