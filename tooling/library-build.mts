import { defineConfig } from 'vite';
import { entrypointNames } from './packages.mjs';

export function libraryBuild(manifest: {
  readonly exports: Readonly<Record<string, unknown>>;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
}) {
  const entries = entrypointNames(manifest).map((name) => [name, `src/${name}.ts`]);
  const dependencies = Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies });
  return defineConfig({
    build: {
      target: 'es2024',
      lib: { entry: Object.fromEntries(entries), formats: ['es'] },
      // An installed package supplies its subpaths as well.
      rollupOptions: {
        external: (id) => dependencies.some((name) => id === name || id.startsWith(`${name}/`)),
      },
    },
  });
}
