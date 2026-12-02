#!/usr/bin/env node
import { inspectDocumentation } from "./documentation-surface.mjs";
import { inspectPackageSurfaces } from "./package-surface.mjs";

const packages = await inspectPackageSurfaces();
const documentation = await inspectDocumentation(packages.surfaces);

if (packages.failures.length) {
  console.error("Package surface guard failed:\n");
  for (const failure of packages.failures) console.error(`  - ${failure}`);
  console.error("\nObserved surface:");
  for (const [name, surface] of packages.surfaces) {
    console.error(`\n  ${name}`);
    console.error(`    values: ${surface.values.join(", ") || "(none)"}`);
    console.error(`    types:  ${surface.types.join(", ") || "(none)"}`);
  }
}
if (documentation.failures.length) {
  if (packages.failures.length) console.error();
  console.error("Documentation guard failed:\n");
  for (const failure of documentation.failures) console.error(`  - ${failure}`);
}
if (packages.failures.length || documentation.failures.length) process.exit(1);

const total = [...packages.surfaces.values()].reduce(
  (sum, surface) => sum + surface.values.length + surface.types.length,
  0,
);
console.log(
  `Public API surface OK (${total} exported identifiers, ${documentation.errorCodes} error codes, ${packages.surfaces.size} entrypoints)`,
);
