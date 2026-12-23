import { readFileSync } from 'node:fs';

export const publishedDirectories = ['packages/reactive', 'packages/dougong', 'packages/platform'];

export function readManifest(directory) {
  return JSON.parse(readFileSync(new URL(`../${directory}/package.json`, import.meta.url), 'utf8'));
}

// The export "./name" ships dist/name.js, which is built from src/name.ts.
export function entrypointNames({ exports }) {
  return Object.keys(exports).map((path) => (path === '.' ? 'index' : path.slice('./'.length)));
}
