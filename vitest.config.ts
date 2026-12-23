import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import typeScriptConfiguration from './tsconfig.base.json' with { type: 'json' };

const sourceRoot = fileURLToPath(new URL('./', import.meta.url));
const aliases = Object.entries(typeScriptConfiguration.compilerOptions.paths).map(
  ([specifier, [target]]) => ({
    find: new RegExp(`^${specifier.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`),
    replacement: resolve(sourceRoot, target!),
  }),
);

export default defineConfig({
  resolve: {
    alias: aliases,
  },

  test: {
    include: ['packages/*/test/**/*.test.ts'],

    execArgv: ['--expose-gc'],

    restoreMocks: true,

    coverage: {
      enabled: true,
      provider: 'v8',
      include: ['packages/*/src/**'],
      thresholds: { statements: 95, functions: 95, branches: 95, lines: 95 },
    },
  },
});
