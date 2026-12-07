import { createHost, definePlugin, type AnyPlugin } from "dougong";
import { allowPermissions, createPlatform, memoryLoader } from "@dougongjs/platform";

// Large enough that per-item work which grows with the item count dominates the result.
const count = 2000;

export interface ScaleBenchmark {
  readonly count: number;
  readonly startMilliseconds: number;
  readonly stopMilliseconds: number;
  readonly activationMilliseconds: number;
}

function independentPlugins(prefix: string): ReadonlyArray<readonly [string, AnyPlugin]> {
  return Array.from({ length: count }, (_, index) => [
    `${prefix}-${index}`,
    definePlugin({ name: `examples.scale.${prefix}-${index}`, setup() {} }),
  ]);
}

async function measure(operation: () => Promise<unknown>) {
  const started = performance.now();
  await operation();
  return performance.now() - started;
}

async function measureHost() {
  await using host = createHost({ name: "benchmark-scale" });
  const change = host.change();
  for (const [id, plugin] of independentPlugins("installation")) change.install(id, { plugin });
  await host.apply(await host.plan(change));
  const startMilliseconds = await measure(() => host.start());
  const stopMilliseconds = await measure(() => host.stop());
  return { startMilliseconds, stopMilliseconds };
}

async function measureActivation() {
  await using host = createHost({ name: "benchmark-activation" });
  await host.start();
  const plugins = independentPlugins("registration");
  await using platform = createPlatform({
    id: "benchmark",
    host,
    apiVersion: "1.0.0",
    authorize: allowPermissions([]),
    load: memoryLoader(plugins),
  });
  await platform.select(
    plugins.map(([reference, plugin]) =>
      platform.catalog.add({
        revision: "1",
        manifest: { name: plugin.name, version: "1.0.0", activation: ["startup"] },
        reference,
      }),
    ),
  );
  return await measure(() => platform.activate("startup"));
}

export async function benchmarkScale(): Promise<ScaleBenchmark> {
  return Object.freeze({
    count,
    ...(await measureHost()),
    activationMilliseconds: await measureActivation(),
  });
}
