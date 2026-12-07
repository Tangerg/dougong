import { readFileSync } from "node:fs";
import { join } from "node:path";

export const publishedDirectories = Object.freeze([
  "packages/reactive",
  "packages/dougong",
  "packages/platform",
]);

// API inspection and the packed consumer must visit every target a supported resolver can select.
export function packageEntrypoints(manifest) {
  if (manifest.type !== "module")
    throw new Error(`${manifest.name}: ESM packages must declare type module`);
  return Object.entries(manifest.exports).map(([subpath, entry]) => {
    const specifier = subpath === "." ? manifest.name : manifest.name + subpath.slice(1);
    if (subpath.includes("*"))
      throw new Error(`${manifest.name}: invalid public subpath '${subpath}'`);
    if (Object.keys(entry).join() !== "types,import")
      throw new Error(
        `${specifier} must declare exactly the ordered export conditions 'types', 'import'`,
      );
    return { specifier, types: entry.types.slice(2), module: entry.import.slice(2) };
  });
}

export function libraryEntrypoints(manifest) {
  return packageEntrypoints(manifest).map(({ specifier, module }) => {
    if (!module.startsWith("dist/"))
      throw new Error(`${manifest.name}: library outputs must be under dist/`);
    const name = module.slice("dist/".length, -".js".length);
    return { specifier, name, source: `src/${name}.ts` };
  });
}
export function workspaceSourceEntrypoints(root) {
  return new Map(
    publishedDirectories.flatMap((directory) => {
      const manifest = JSON.parse(readFileSync(join(root, directory, "package.json"), "utf8"));
      return libraryEntrypoints(manifest).map(({ specifier, source }) => [
        specifier,
        `${directory}/${source}`,
      ]);
    }),
  );
}
