import { serviceBasics } from "./01-service.ts";
import { extensionAndEvent } from "./02-extension-event.ts";
import { lifetimeOwnership } from "./03-lifetime.ts";
import { reactiveLifetime } from "./04-reactive.ts";
import { configurationAndFailure } from "./05-configuration-failure.ts";
import { contractsAndGroups } from "./06-contracts-groups.ts";
import { diagnostics } from "./07-diagnostics.ts";
import { lazyPlatform } from "./08-platform.ts";
import { planetScenario } from "./09-planet.ts";
import { lynxScenario } from "./10-lynx.ts";
import { declarativePlan } from "./11-declarative-plan.ts";
import { hotModuleReplacement } from "./12-hot-module-replacement.ts";
import type { Example, ExampleResult } from "./example.ts";

const examples: ReadonlyArray<Example> = [
  serviceBasics,
  extensionAndEvent,
  lifetimeOwnership,
  reactiveLifetime,
  configurationAndFailure,
  contractsAndGroups,
  diagnostics,
  lazyPlatform,
  planetScenario,
  lynxScenario,
  declarativePlan,
  hotModuleReplacement,
];

export async function runAllExamples(): Promise<ReadonlyArray<ExampleResult>> {
  const results: ExampleResult[] = [];
  for (const example of examples) results.push(await example());
  return Object.freeze(results);
}
