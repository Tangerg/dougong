import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { publishedDirectories } from "./packages.mjs";
import { runtimeBaseline } from "./runtime-baseline.mjs";

const documentPatterns = ["README*.md", "docs/**/*.md", "packages/*/README.md"];
const projectionName = "runtime-baseline";
const openingMarker = `<!-- ${projectionName}:start -->`;
const closingMarker = `<!-- ${projectionName}:end -->`;
const runtimeDescription = [
  `Node.js \`${runtimeBaseline.engines.node}\``,
  ...runtimeBaseline.browserslist.map((target) => target.replace(" >= ", " ≥ ")),
].join(", ");

export function runtimeProjectionChanges(root) {
  const changes = [];
  const capture = (path, project) => {
    const current = readFileSync(join(root, path), "utf8");
    const generated = project(current);
    if (current !== generated) changes.push({ path, generated });
  };
  for (const directory of [".", ...publishedDirectories, "examples"]) {
    capture(directory === "." ? "package.json" : `${directory}/package.json`, (source) => {
      const manifest = JSON.parse(source);
      manifest.engines = runtimeBaseline.engines;
      if (directory !== "examples") manifest.browserslist = runtimeBaseline.browserslist;
      return `${JSON.stringify(manifest, null, 2)}\n`;
    });
  }
  for (const path of globSync(documentPatterns, { cwd: root }).sort()) {
    capture(path, (source) => {
      const opening = source.indexOf(openingMarker);
      const closing = source.indexOf(closingMarker);
      if (opening < 0 && closing < 0) return source;
      if (
        opening < 0 ||
        closing < opening ||
        source.indexOf(openingMarker, opening + openingMarker.length) !== -1 ||
        source.indexOf(closingMarker, closing + closingMarker.length) !== -1
      )
        throw new Error(`${join(root, path)}: expected one ${projectionName} region`);
      return (
        source.slice(0, opening + openingMarker.length) + runtimeDescription + source.slice(closing)
      );
    });
  }
  return changes;
}
