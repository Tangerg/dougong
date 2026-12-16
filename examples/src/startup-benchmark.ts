import { createHost, definePlugin } from "dougong";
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
  const host = createHost({ name: "benchmark-independent" });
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
  const elapsed = await measure(() => host.start());
  await host.stop();
  return elapsed;
}

function link(index: number): Service<number> {
  return service<number>(`examples/benchmark/link-${index}`);
}

async function measureChained() {
  const host = createHost({ name: "benchmark-chained" });
  const initial = host.change();
  initial.install("link-0", {
    plugin: definePlugin({
      name: "examples.benchmark.link-0",
      provides: { value: link(0) },
      async setup() {
        await delay(delayMilliseconds);
        return { value: 0 };
      },
    }),
  });
  for (let index = 1; index < plugins; index++) {
    const previous = link(index - 1);
    const current = link(index);
    initial.install(`link-${index}`, {
      plugin: definePlugin({
        name: `examples.benchmark.link-${index}`,
        requires: { previous },
        provides: { value: current },
        async setup(context) {
          await delay(delayMilliseconds);
          return { value: context.dependencies.previous + 1 };
        },
      }),
    });
  }
  await host.apply(await host.plan(initial));
  const elapsed = await measure(() => host.start());
  await host.stop();
  return elapsed;
}

export async function benchmarkStartup(): Promise<StartupBenchmark> {
  return Object.freeze({
    plugins,
    delayMilliseconds,
    independentMilliseconds: await measureIndependent(),
    chainedMilliseconds: await measureChained(),
  });
}
