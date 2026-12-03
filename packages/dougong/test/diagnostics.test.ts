import { expect, it } from "vitest";
import { createHost, definePlugin, type HostSnapshot, type LifetimeContext } from "../src/index";

it("publishes one starting snapshot before an empty Host commits", async () => {
  const host = createHost();
  const snapshots: HostSnapshot[] = [];
  using subscription = host.diagnostics.subscribe(() => {
    snapshots.push(host.diagnostics.get());
  });

  await host.start();

  expect(snapshots.map(({ status }) => status)).toEqual(["starting", "running"]);
  expect(host.diagnostics.get()).toBe(snapshots[1]);
  subscription[Symbol.dispose]();
  await host.stop();
});

it("separates planning from the visible startup transition", async () => {
  const host = createHost();
  let validating: HostSnapshot | undefined;
  let preparing: HostSnapshot | undefined;
  const plugin = definePlugin({
    name: "diagnostics.startup",
    configuration: {
      "~standard": {
        version: 1,
        vendor: "test",
        validate() {
          validating = host.diagnostics.get();
          return { value: undefined };
        },
      },
    },
    setup() {
      preparing = host.diagnostics.get();
    },
  });
  const initial = host.change();
  initial.install(plugin, { id: "startup" });
  await host.apply(await host.plan(initial));
  const snapshots: HostSnapshot[] = [];
  using subscription = host.diagnostics.subscribe(() => {
    snapshots.push(host.diagnostics.get());
  });

  await host.start();

  expect(validating).toMatchObject({ status: "stopped", installations: [], stateRevision: 0 });
  expect(preparing?.status).toBe("starting");
  expect(snapshots.filter(({ status }) => status === "starting")).toEqual([preparing]);
  expect(host.diagnostics.get().status).toBe("running");
  subscription[Symbol.dispose]();
  await host.stop();
});

it("caches immutable projections while resource changes do not advance stateRevision", async () => {
  let scope!: LifetimeContext;
  const host = createHost();
  const initial = host.change();
  initial.install(
    definePlugin({
      name: "a",
      setup({ lifetime }) {
        scope = lifetime;
      },
    }),
    { id: "a" },
  );
  await host.apply(await host.plan(initial));
  expect(host.diagnostics.get()).toBe(host.diagnostics.get());
  await host.start();
  const before = host.diagnostics.get(),
    revision = host.stateRevision;
  const cleanup = scope.defer(() => undefined);
  const after = host.diagnostics.get();
  expect(after).not.toBe(before);
  expect(after.stateRevision).toBe(revision);
  expect(Object.isFrozen(after.installations)).toBe(true);
  expect(host.diagnostics.get()).toBe(after);
  await cleanup[Symbol.asyncDispose]();
  expect(host.diagnostics.get()).not.toBe(after);
  await host.stop();
  expect(host.diagnostics.get().installations[0]?.lifetime).toBeUndefined();
});
