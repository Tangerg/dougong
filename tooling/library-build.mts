import { defineConfig } from "vite";
import generateDeclarations from "unplugin-dts/vite";
import { sourceEntrypoints, supportedBrowsers } from "./packages.mjs";

const browserTargets = supportedBrowsers().map(
  ({ browser, minimum }) => browser.toLowerCase() + minimum,
);

export function libraryBuild(manifest: {
  readonly name: string;
  readonly exports: Readonly<Record<string, unknown>>;
  readonly dependencies?: Readonly<Record<string, string>>;
}) {
  const entries = Object.fromEntries(
    sourceEntrypoints(manifest).map(({ name, source }) => [name, source]),
  );
  const dependencies = Object.keys(manifest.dependencies ?? {});
  return defineConfig({
    plugins: [
      generateDeclarations({
        tsconfigPath: "./tsconfig.json",
        entryRoot: "src",
        include: ["src"],
        pathsToAliases: false,
      }),
    ],
    build: {
      target: browserTargets,
      lib: {
        entry: entries,
        formats: ["es"],
        fileName: (_format, entry) => `${entry}.js`,
      },
      // A subpath is supplied by the same installed package as its root.
      rollupOptions: {
        external: (id) => dependencies.some((name) => id === name || id.startsWith(name + "/")),
      },
    },
  });
}
