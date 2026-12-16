import { mergeConfig } from "vite";
import { libraryBuild } from "../../tooling/library-build.mjs";
import manifest from "./package.json" with { type: "json" };

// Ship the semver functions as ESM so native consumers do not need a CommonJS loader.
export default mergeConfig(libraryBuild(manifest), {
  // Eliminate semver’s Node-only debug branch at build time.
  define: { process: "undefined" },
  build: { license: { fileName: "THIRD-PARTY-LICENSES.md" } },
});
