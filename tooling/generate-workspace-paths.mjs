import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { libraryEntrypoints, publishedDirectories } from "./packages.mjs";

const configurationFile = new URL("../tsconfig.base.json", import.meta.url);
const configuration = JSON.parse(readFileSync(configurationFile, "utf8"));
const paths = Object.fromEntries(
  publishedDirectories.flatMap((directory) => {
    const manifestFile = new URL(`../${directory}/package.json`, import.meta.url);
    const manifest = JSON.parse(readFileSync(manifestFile, "utf8"));
    return libraryEntrypoints(manifest).map(({ specifier, source }) => [
      specifier,
      [`${directory}/${source}`],
    ]);
  }),
);
const { compilerOptions } = configuration;
if (compilerOptions.baseUrl !== "." || !isDeepStrictEqual(compilerOptions.paths, paths)) {
  if (process.argv.includes("--check"))
    throw new Error(
      "Workspace source paths differ from package exports. Run pnpm generate:workspace-paths.",
    );

  Object.assign(compilerOptions, { baseUrl: ".", paths });
  const prettier = await import("prettier");
  const filepath = fileURLToPath(configurationFile);
  const options = await prettier.resolveConfig(filepath);
  writeFileSync(
    filepath,
    await prettier.format(JSON.stringify(configuration), { ...options, filepath }),
  );
}
