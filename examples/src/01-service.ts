import { createHost, definePlugin } from "dougong";
import { service } from "dougong/contracts";
import type { ExampleResult } from "./example.ts";

interface Clock {
  now(): string;
}

const CLOCK = service<Clock>("examples/basics/clock");

export async function serviceBasics(): Promise<ExampleResult> {
  const trace: string[] = [];

  const clockPlugin = definePlugin({
    name: "examples.basics.clock",
    provides: { clock: CLOCK },
    setup: () => ({ clock: { now: () => "09:30" } }),
  });

  const greeterPlugin = definePlugin({
    name: "examples.basics.greeter",
    requires: { clock: CLOCK },
    setup(context) {
      trace.push(`plugin:${context.dependencies.clock.now()}`);
    },
  });

  await using host = createHost({ name: "service-basics" });
  const initial = host.change();
  initial.install("greeter", { plugin: greeterPlugin });
  initial.install("clock", { plugin: clockPlugin });
  await host.apply(await host.plan(initial));
  await host.start();

  trace.push(`host:${host.useSync(CLOCK, (clock) => clock.now())}`);

  return {
    title: "A stable Service and the declaration that reaches it",
    facts: [
      "The provider started before its consumer even though it was installed second.",
      `Observed ${trace.join(" → ")}.`,
      "Plugins read declared aliases. Application code borrows the clock synchronously with host.useSync().",
    ],
  };
}
