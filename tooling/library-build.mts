import { defineConfig } from "vite";
import generateDeclarations from "unplugin-dts/vite";
import { libraryEntrypoints } from "./packages.mjs";
import { runtimeBaseline } from "./runtime-baseline.mjs";

export function libraryBuild(
  manifest: {
    readonly name: string;
    readonly type: string;
    readonly exports: Readonly<Record<string, { readonly types: string; readonly import: string }>>;
    readonly dependencies?: Readonly<Record<string, string>>;
  },
  programs: Record<string, string> = {},
) {
  const entries = Object.fromEntries(
    libraryEntrypoints(manifest).map(({ name, source }) => [name, source]),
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
      target: [...runtimeBaseline.buildTargets],
      lib: {
        entry: { ...entries, ...programs },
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
