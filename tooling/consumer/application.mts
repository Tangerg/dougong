import {
  createHost,
  DougongError,
  definePlugin,
  extensionPoint,
  service,
  type ChildLifetime,
  type LifetimeContext,
} from "dougong";
import { onAbort } from "dougong/advanced";
import { bridge, computed, signal } from "@dougongjs/reactive";
import { createPlatform, memoryLoader } from "@dougongjs/platform";

// Packing can break entry points and the single Core module that every package shares.

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const GREETING = service<{ greet(name: string): string }>("consumer/greeting");
const ACTIONS = extensionPoint<() => string>("consumer/actions");
const REMOTE = service<{ value: string }>("consumer/remote");
let owner!: LifetimeContext;
let child!: ChildLifetime;
let released = 0;
const greeting = definePlugin({
  name: "consumer.greeting",
  provides: { greeting: GREETING },
  setup({ lifetime, contributions }) {
    owner = lifetime;
    child = lifetime.child("consumer-work");
    contributions.add(ACTIONS, "hello", () => "hello", child);
    lifetime.use({
      [Symbol.dispose]() {
        released++;
      },
    });
    return { greeting: { greet: (name) => `Hello, ${name}` } };
  },
});
const host = createHost();
const initial = host.change();
initial.install("greeting", { plugin: greeting });
await host.apply(await host.plan(initial));
await host.start();

const actions = host.contributions(ACTIONS);
assert(
  (await actions.use(actions.get()[0], (run) => run())) === "hello",
  "Cannot borrow a listed contribution",
);
let childReleases = 0;
await child.acquire(() => ({
  [Symbol.dispose]() {
    childReleases++;
  },
}));
await child[Symbol.asyncDispose]();
assert(
  actions.get().length === 0 && childReleases === 1,
  "Closing a child Lifetime must withdraw its contribution and release its resource",
);
assert(
  (await host.use(GREETING, (value) => value.greet("consumer"))) === "Hello, consumer",
  "Packed core cannot provide a borrowed service",
);

const source = signal(2);
const local = bridge(owner, source);
const doubled = computed(() => local.get() * 2);
source.set(3);
assert(doubled.get() === 6, "Packed reactive cannot bridge a signal into a Lifetime");
const controller = new AbortController();
let aborted = 0;
onAbort(controller.signal, () => aborted++);
controller.abort();
assert(aborted === 1, "Packed advanced entry cannot observe cancellation");

const remote = definePlugin({
  name: "consumer.remote",
  requires: { greeting: GREETING },
  provides: { remote: REMOTE },
  setup({ dependencies }) {
    return { remote: { value: dependencies.greeting.greet("remote") } };
  },
});
const platform = createPlatform({
  id: "consumer-delivery",
  host,
  apiVersion: "1.0.0",
  load: memoryLoader<string>([["module", remote]]),
});
const artifact = {
  revision: "remote-content-1",
  manifest: { name: remote.name, version: "1.0.0" },
  reference: "module",
};
const [selected] = await platform.select([platform.catalog.add(artifact)]);
await platform.activate([selected]);
assert(
  (await host.use(REMOTE, (value) => value.value)) === "Hello, remote",
  "Packed Platform activation did not use the packed core",
);
let duplicate: unknown;
try {
  platform.catalog.add(artifact);
} catch (error) {
  duplicate = error;
}
assert(
  duplicate instanceof DougongError,
  "Platform errors must extend the application's DougongError",
);

await platform[Symbol.asyncDispose]();
await host[Symbol.asyncDispose]();
assert(released === 1, "Packed resource protocol failed to release exactly once");
console.log("Packed consumer OK: ESM entry points, declarations, resources and Platform");
