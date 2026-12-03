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

const curriculum = [
  {
    id: "01",
    run: serviceBasics,
    stage: "atoms",
    introduces: ["service", "provides", "requires", "change-set", "host.use"],
  },
  {
    id: "02",
    run: extensionAndEvent,
    stage: "atoms",
    introduces: [
      "extension-point",
      "contribute",
      "contribution-view",
      "event",
      "contribution-dispose",
    ],
  },
  {
    id: "03",
    run: lifetimeOwnership,
    stage: "atoms",
    introduces: ["defer", "child-lifetime", "spawn", "abort-signal"],
  },
  {
    id: "04",
    run: reactiveLifetime,
    stage: "atoms",
    introduces: ["signal", "computed", "batch", "observe"],
  },
  {
    id: "05",
    run: configurationAndFailure,
    stage: "composition",
    introduces: [
      "configuration-schema",
      "configuration-validation",
      "plugin-description",
      "setup-failure",
      "rollback",
    ],
  },
  {
    id: "06",
    run: contractsAndGroups,
    stage: "composition",
    introduces: ["contract-family", "group", "atomic-commit", "group-removal"],
  },
  {
    id: "07",
    run: diagnostics,
    stage: "composition",
    introduces: [
      "diagnostics-view",
      "lifetime-snapshot",
      "terminal-detachment",
      "view-finalization",
    ],
  },
  {
    id: "08",
    run: lazyPlatform,
    stage: "composition",
    introduces: ["manifest", "permissions", "data-preview", "activation", "derived-activation"],
  },
  {
    id: "09",
    run: planetScenario,
    stage: "applications",
    introduces: ["call-time-selection", "live-provider-swap", "platform-ownership"],
  },
  {
    id: "10",
    run: lynxScenario,
    stage: "applications",
    introduces: ["domain-catalog", "workspace-ownership", "registration-update"],
  },
  {
    id: "11",
    run: declarativePlan,
    stage: "applications",
    introduces: ["desired-state", "content-revision", "activation-plan"],
  },
  {
    id: "12",
    run: hotModuleReplacement,
    stage: "applications",
    introduces: [
      "module-graph",
      "invalidation-closure",
      "multi-registration-hot-module-replacement",
    ],
  },
] as const;

export type ExampleStage = (typeof curriculum)[number]["stage"];

export async function runAllExamples() {
  const results = [];
  for (const { id, stage, introduces, run } of curriculum) {
    const { title, facts } = await run();
    results.push(
      Object.freeze({
        id,
        stage,
        title,
        introduces: Object.freeze(introduces),
        facts: Object.freeze(facts),
      }),
    );
  }
  return Object.freeze(results);
}
