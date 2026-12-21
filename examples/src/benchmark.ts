import {
  benchmarkBatchedWrites,
  benchmarkBranchSwitches,
  benchmarkConfiguration,
  benchmarkContributionUpdates,
  benchmarkConvergingBranches,
  benchmarkLifetimeDiagnostics,
  benchmarkObservedReads,
  benchmarkRepeatedReads,
  benchmarkScale,
  benchmarkScopedListeners,
  benchmarkStableProjection,
} from "./scale-benchmark.ts";
import { benchmarkLeafPlans, benchmarkStartup } from "./startup-benchmark.ts";

const startup = await benchmarkStartup();
console.log(`${startup.plugins} plugins × ${startup.delayMilliseconds} ms setup`);
console.log(`  independent topology: ${startup.independentMilliseconds.toFixed(1)} ms`);
console.log(`  dependency chain:     ${startup.chainedMilliseconds.toFixed(1)} ms`);

const depth = 4096;
const plans = 128;
const planning = await benchmarkLeafPlans(depth, plans);
console.log(
  `${plans} leaf replacement plans on a chain of ${depth} plugins: ${planning.toFixed(2)} ms`,
);

const scale = await benchmarkScale();
console.log(`${scale.count} independent plugins`);
console.log(`  Host plan:            ${scale.planMilliseconds.toFixed(2)} ms`);
console.log(`  Host apply (planned): ${scale.installMilliseconds.toFixed(2)} ms`);
console.log(`  Host start:           ${scale.startMilliseconds.toFixed(1)} ms`);
console.log(`  Host stop:            ${scale.stopMilliseconds.toFixed(1)} ms`);
console.log(
  `  ${scale.replacements} single-installation replacements with diagnostics: ${scale.observedReplacementMilliseconds.toFixed(2)} ms`,
);
console.log(`  Platform activation:  ${scale.activationMilliseconds.toFixed(1)} ms`);
console.log(
  `  ${scale.repeatedActivations} single-registration updates at the same version: ${scale.updateMilliseconds.toFixed(2)} ms`,
);
console.log(
  `  ${scale.repeatedActivations} previews and reactivations by event name: ${scale.eventReuseMilliseconds.toFixed(2)} ms`,
);
console.log(
  `  ${scale.repeatedActivations} single-registration reactivations: ${scale.reuseMilliseconds.toFixed(2)} ms`,
);
console.log(
  `  ${scale.repeatedActivations} single-registration reactivations with diagnostics: ${scale.observedReuseMilliseconds.toFixed(2)} ms`,
);
console.log(
  `  ${scale.repeatedActivations} empty activations with diagnostics: ${scale.observedEmptyActivationMilliseconds.toFixed(2)} ms`,
);
console.log(
  `  ${scale.groupPairs} empty Group create/remove pairs: ${scale.groupMilliseconds.toFixed(2)} ms`,
);
console.log(
  `  ${scale.groupPairs} empty Group create/remove pairs with diagnostics: ${scale.observedGroupMilliseconds.toFixed(2)} ms`,
);

const settings = 10000;
const snapshots = 50;
const capture = benchmarkConfiguration(settings, snapshots);
console.log(
  `${snapshots} configuration snapshots of ${settings} numbers: ${capture.toFixed(2)} ms`,
);

const scopes = 4000;
const registration = await benchmarkScopedListeners(scopes, "siblings");
console.log(`${scopes} child Lifetimes, one listener each: ${registration.toFixed(2)} ms`);
const nested = await benchmarkScopedListeners(scopes, "chain");
console.log(`${scopes} nested Lifetimes, one listener each: ${nested.toFixed(2)} ms`);

const borrows = 600;
for (const [children, cleanups] of [
  [0, 0],
  [0, 10000],
  [1600, 0],
] as const) {
  const elapsed = await benchmarkLifetimeDiagnostics(children, cleanups, borrows);
  console.log(
    `${borrows} observed borrows with ${children} children and ${cleanups} cleanups: ${elapsed.toFixed(2)} ms`,
  );
}

const inputs = 2000;
const reads = 20000;
const cachedReads = benchmarkObservedReads(inputs, reads);
console.log(
  `${reads} cached reads of ${inputs} inputs after unrelated writes: ${cachedReads.toFixed(2)} ms`,
);

const recalculations = 100;
const repeatedReads = benchmarkRepeatedReads(inputs, recalculations);
console.log(
  `${recalculations} recalculations with repeated reads of ${inputs} inputs: ${repeatedReads.toFixed(2)} ms`,
);

const switches = 1000;
const switching = benchmarkBranchSwitches(inputs, switches);
console.log(
  `${switches} switches between branches sharing ${inputs} inputs: ${switching.toFixed(2)} ms`,
);

const branches = 200;
const changes = 10;
const converging = benchmarkConvergingBranches(branches, changes);
console.log(
  `${changes} writes through ${branches} branches shared by ${branches} outputs: ${converging.toFixed(2)} ms`,
);

const projections = 2000;
const evenWrites = 300;
const stable = benchmarkStableProjection(projections, evenWrites);
console.log(
  `${evenWrites} writes preserving parity for ${projections} derived subscribers: ${stable.toFixed(2)} ms`,
);

const width = 500;
const batches = 40;
const writes = 500;
console.log(`${batches} batches of ${writes} writes to ${width} subscribers`);
for (const topology of ["signal", "independent", "shared"] as const) {
  const propagation = benchmarkBatchedWrites(topology, width, batches, writes);
  console.log(`  ${topology}: ${propagation.toFixed(2)} ms`);
}

const entries = 6000;
const updates = 12000;
const publication = await benchmarkContributionUpdates(entries, updates);
console.log(`${updates} updates to one of ${entries} contributions: ${publication.toFixed(2)} ms`);
