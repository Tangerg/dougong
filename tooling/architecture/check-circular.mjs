#!/usr/bin/env node

import { analyzeDependencies, findDependencyCycle } from "./analyze-dependencies.mjs";

const cycle = findDependencyCycle(analyzeDependencies().modules);
if (cycle) {
  console.error(`[check-circular] Found a circular dependency:\n  ${cycle.join(" > ")}`);
  console.error(
    "Move the shared protocol to its owning lower responsibility before adding the dependency.",
  );
  process.exit(1);
}
console.log("[check-circular] OK: 0 cycles; responsibility dependencies are acyclic.");
