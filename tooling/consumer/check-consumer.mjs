#!/usr/bin/env node

// Behavior is tested against source. This check installs what npm would receive, so a missing
// file, a leaked workspace path or a declaration that NodeNext cannot compile fails here.
import { execFileSync } from 'node:child_process';
import {
  cpSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import manifest from '../../package.json' with { type: 'json' };
import { publishedDirectories } from '../packages.mjs';

const root = realpathSync(fileURLToPath(new URL('../../', import.meta.url)));
const workspace = realpathSync(mkdtempSync(join(tmpdir(), 'dougong-consumer-')));
const run = (command, ...parameters) =>
  execFileSync(command, parameters, { cwd: workspace, stdio: 'inherit' });

try {
  const tarballs = {};
  for (const directory of publishedDirectories) {
    const { name } = JSON.parse(readFileSync(join(root, directory, 'package.json'), 'utf8'));
    const destination = join(workspace, 'tarballs', directory);
    mkdirSync(destination, { recursive: true });
    execFileSync('pnpm', ['pack', '--pack-destination', destination], {
      cwd: join(root, directory),
      stdio: 'pipe',
    });
    tarballs[name] = `file:${join(destination, globSync('*.tgz', { cwd: destination })[0])}`;
  }
  writeFileSync(
    join(workspace, 'package.json'),
    JSON.stringify({
      name: 'isolated-consumer',
      private: true,
      type: 'module',
      packageManager: manifest.packageManager,
      dependencies: tarballs,
    }),
  );
  // Overrides make the packed Platform resolve the packed Core instead of a registry release.
  writeFileSync(join(workspace, 'pnpm-workspace.yaml'), `overrides: ${JSON.stringify(tarballs)}\n`);
  run('pnpm', 'install', '--prefer-offline');
  for (const name of Object.keys(tarballs))
    for (const file of globSync(`node_modules/${name}/dist/**/*.{js,d.ts}`, { cwd: workspace }))
      if (readFileSync(join(workspace, file), 'utf8').includes(root))
        throw new Error(`${file} contains the workspace path ${root}`);

  for (const fixture of [
    'application.mts',
    'contracts.mts',
    'isolated-contracts.mjs',
    'isolated-execution.mjs',
    'tsconfig.json',
    'tsconfig.contracts.json',
  ])
    cpSync(new URL(fixture, import.meta.url), join(workspace, fixture));
  const compile = (project, ...options) =>
    run(process.execPath, join(root, 'node_modules/typescript/bin/tsc'), '-p', project, ...options);
  const bundler = ['--module', 'ESNext', '--moduleResolution', 'Bundler'];
  compile('tsconfig.contracts.json');
  compile('tsconfig.contracts.json', ...bundler);
  compile('tsconfig.json');
  // Downlevel TypeScript helpers can accept disposers rejected by native using.
  compile('tsconfig.json', ...bundler, '--target', 'ESNext', '--outDir', 'native');
  compile('tsconfig.json', '--noEmit', '--lib', 'ES2024,ESNext.Disposable,DOM');
  compile('tsconfig.json', '--noEmit', ...bundler, '--lib', 'ES2024,ESNext.Disposable,WebWorker');
  compile(
    'tsconfig.json',
    '--noEmit',
    '--typeRoots',
    join(root, 'node_modules/@types'),
    '--types',
    'node',
  );
  // A small re-export can bypass the runtime checks if the package claims to be side-effect free.
  const entry = join(workspace, 'advanced.mjs');
  writeFileSync(entry, 'export { isTrimmedText } from "dougong/advanced";\n');
  await build({
    root: workspace,
    configFile: false,
    logLevel: 'warn',
    build: { lib: { entry, formats: ['es'], fileName: () => 'advanced.mjs' } },
  });
  for (const missing of ['es2022', 'dispose', 'asyncDispose', 'isError'])
    run(process.execPath, 'isolated-contracts.mjs', missing);
  run(process.execPath, 'native/application.mjs');
  run(
    process.execPath,
    '--experimental-vm-modules',
    '--experimental-import-meta-resolve',
    'isolated-execution.mjs',
  );
} finally {
  rmSync(workspace, { recursive: true, force: true });
}
