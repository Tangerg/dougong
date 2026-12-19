import { readFileSync } from "node:fs";
import { join } from "node:path";
import workspace from "../package.json" with { type: "json" };

export const publishedDirectories = Object.freeze([
  "packages/reactive",
  "packages/dougong",
  "packages/platform",
]);

export function supportedBrowsers() {
  return workspace.browserslist.map((query) => {
    const [, browser, minimum] = /^([A-Za-z]+) >= (\d+(?:\.\d+){0,2})$/.exec(query) ?? [];
    if (!browser || !minimum)
      throw new Error(`Expected a browser and minimum version, got ${query}`);
    return { browser, minimum };
  });
}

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
