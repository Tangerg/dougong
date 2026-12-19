import assert from "node:assert/strict";
import { createHost, definePlugin, type Host } from "dougong";
import { service, type Service } from "dougong/contracts";

const plugins = 20;
const delayMilliseconds = 20;

export interface StartupBenchmark {
  readonly plugins: number;
  readonly delayMilliseconds: number;
  readonly independentMilliseconds: number;
  readonly chainedMilliseconds: number;
}

function delay(milliseconds: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, milliseconds));
}

async function measure(operation: () => Promise<unknown>) {
  const started = performance.now();
  await operation();
  return performance.now() - started;
}

async function measureIndependent() {
  await using host = createHost({ name: "benchmark-independent" });
  const initial = host.change();
  for (let index = 0; index < plugins; index++) {
    initial.install(`independent-${index}`, {
      plugin: definePlugin({
        name: `examples.benchmark.independent-${index}`,
        async setup() {
          await delay(delayMilliseconds);
        },
      }),
    });
  }
  await host.apply(await host.plan(initial));
  return await measure(() => host.start());
}

function link(index: number): Service<number> {
  return service<number>(`examples/benchmark/link-${index}`);
}

function chainLink(index: number, latency: number) {
  const name = `examples.benchmark.link-${index}`;
  const provides = { value: link(index) };
  async function provide(value: number) {
    if (latency) await delay(latency);
    return { value };
  }
  if (index === 0) return { plugin: definePlugin({ name, provides, setup: () => provide(0) }) };
  return {
    plugin: definePlugin({
      name,
      provides,
      requires: { previous: link(index - 1) },
      setup: ({ dependencies }) => provide(dependencies.previous + 1),
    }),
  };
}

async function installChain(host: Host, length: number, latency: number) {
  const initial = host.change();
  for (let index = 0; index < length; index++)
    initial.install(`link-${index}`, chainLink(index, latency));
  await host.apply(await host.plan(initial));
}

async function measureChained() {
  await using host = createHost({ name: "benchmark-chained" });
  await installChain(host, plugins, delayMilliseconds);
  return await measure(() => host.start());
}

export async function benchmarkLeafPlans(depth: number, iterations: number) {
  await using host = createHost({ name: "benchmark-planning" });
  await installChain(host, depth, 0);
  await host.start();
  const last = depth - 1;
  assert.equal(
    host.useSync(link(last), (value) => value),
    last,
  );
  const leaf = host.installation(`link-${last}`)!;
  const replacement = chainLink(last, 0);
  return await measure(async () => {
    for (let revision = 1; revision <= iterations; revision++) {
      const change = host.change();
      change.replace(leaf, { ...replacement, origin: { revision } });
      const { report } = await host.plan(change);
      assert.deepEqual(report.stopOrder, [leaf.id]);
      assert.equal(report.candidates.action, "prepare");
      assert.deepEqual(report.candidates.installations, [
        { id: leaf.id, origin: { __proto__: null, revision } },
      ]);
    }
  });
}

export async function benchmarkStartup(): Promise<StartupBenchmark> {
  return Object.freeze({
    plugins,
    delayMilliseconds,
    independentMilliseconds: await measureIndependent(),
    chainedMilliseconds: await measureChained(),
  });
}
