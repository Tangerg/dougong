import { readFileSync } from "node:fs";
import { join } from "node:path";

export const publishedDirectories = Object.freeze([
  "packages/reactive",
  "packages/dougong",
  "packages/platform",
]);

// Each export "./name" ships dist/name.js, which the library build compiles from src/name.ts.
export function sourceEntrypoints(manifest) {
  return Object.keys(manifest.exports).map((subpath) => {
    const name = subpath === "." ? "index" : subpath.slice("./".length);
    const specifier = subpath === "." ? manifest.name : `${manifest.name}/${name}`;
    return { specifier, name, source: `src/${name}.ts` };
  });
}

export function workspaceSourceEntrypoints(root) {
  return new Map(
    publishedDirectories.flatMap((directory) => {
      const manifest = JSON.parse(readFileSync(join(root, directory, "package.json"), "utf8"));
      return sourceEntrypoints(manifest).map(({ specifier, source }) => [
        specifier,
        `${directory}/${source}`,
      ]);
    }),
  );
}
