import { expect, it, vi } from "vitest";
import { installPlugin } from "../../../shared/test-support/plugins";
import {
  createHost,
  definePlugin,
  event,
  extensionPoint,
  type HostSnapshot,
  type LifetimeContext,
  service,
} from "../src/index";

it("publishes one starting snapshot before an empty Host commits", async () => {
  await using host = createHost();
  const snapshots: HostSnapshot[] = [];
  using subscription = host.diagnostics.subscribe(() => {
    snapshots.push(host.diagnostics.get());
  });

  await host.start();

  expect(snapshots.map(({ status }) => status)).toEqual(["starting", "running"]);
  expect(host.diagnostics.get()).toBe(snapshots[1]);
  subscription[Symbol.dispose]();
});

it("separates planning from the visible startup transition", async () => {
  await using host = createHost();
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
  initial.install("startup", { plugin });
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
});

it("caches immutable projections while resource changes do not advance stateRevision", async () => {
  let scope!: LifetimeContext;
  const host = createHost();
  await installPlugin(host, {
    name: "a",
    setup({ lifetime }) {
      scope = lifetime;
    },
  });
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

it("publishes committed Host availability only with the matching contribution snapshot", async () => {
  const value = service<number>("audit/committed-value");
  const values = extensionPoint<number>("audit/committed-values");
  const plugin = (current: number) =>
    definePlugin({
      name: "audit.commit-publication",
      provides: { value },
      setup(context) {
        context.contributions.add(values, "value", current);
        return { value: current };
      },
    });
  await using host = createHost();
  const initial = host.change();
  initial.install("provider", { plugin: plugin(1) });
  await host.apply(await host.plan(initial));
  const installation = host.installation("provider")!;
  const contributions = host.contributions(values);
  await host.start();
  const observations: Array<readonly [number, number | undefined]> = [];
  const readings: Promise<unknown>[] = [];
  let revision = host.stateRevision;
  using subscription = host.diagnostics.subscribe(() => {
    const snapshot = host.diagnostics.get();
    if (snapshot.status !== "running" || snapshot.stateRevision === revision) return;
    revision = snapshot.stateRevision;
    readings.push(
      host.use(value, (current) => {
        return contributions.use(`${installation.id}/value`, (entry) => {
          observations.push([current, entry]);
        });
      }),
    );
  });
  const change = host.change();
  change.replace(installation, { plugin: plugin(2) });
  await host.apply(await host.plan(change));
  await Promise.all(readings);
  expect(observations).toEqual([[2, 2]]);
  subscription[Symbol.dispose]();
});

it.each(["startup", "change"] as const)(
  "publishes failed cleanup ownership with a quarantined Host after %s",
  async (operation) => {
    const cleanup = vi.fn<() => void>(() => {
      throw new Error("audit cleanup failure");
    });
    const original = definePlugin({ name: "audit.owner", setup() {} });
    const broken = definePlugin({
      name: "audit.owner",
      setup(context) {
        context.lifetime.defer(cleanup);
        throw new Error("audit setup failure");
      },
    });
    const host = createHost();
    const initial = host.change();
    initial.install("owner", { plugin: operation === "startup" ? broken : original });
    await host.apply(await host.plan(initial));
    if (operation === "change") await host.start();
    const snapshots: ReturnType<typeof host.diagnostics.get>[] = [];
    using _subscription = host.diagnostics.subscribe(() => {
      const snapshot = host.diagnostics.get();
      if (snapshot.status === "quarantined") snapshots.push(snapshot);
    });
    let command: Promise<unknown>;
    if (operation === "startup") command = host.start();
    else {
      const change = host.change();
      change.replace(host.installation("owner")!, { plugin: broken });
      command = host.apply(await host.plan(change));
    }
    await expect(command).rejects.toMatchObject({ code: "HOST_QUARANTINED" });
    expect(snapshots.length).toBeGreaterThan(0);
    for (const snapshot of snapshots) {
      expect(snapshot.installations.every((record) => record.status !== "running")).toBe(true);
      expect(snapshot.unresolved.some((record) => record.lifetime.unresolved.length > 0)).toBe(
        true,
      );
    }
    await expect(host.stop()).rejects.toMatchObject({ code: "HOST_QUARANTINED" });
    expect(cleanup).toHaveBeenCalledOnce();
  },
);

it("projects sealed descendants before resource withdrawal can notify observers", async () => {
  const notice = event<void>("audit/sealed-lifetime");
  const host = createHost();
  await installPlugin(
    host,
    {
      name: "audit.sealed-lifetime",
      setup(context) {
        context.events.on(notice, () => undefined);
        context.events.on(notice, () => undefined, context.lifetime.child("child"));
      },
    },
    "owner",
  );
  await host.start();
  const phases: string[] = [];
  using _subscription = host.diagnostics.subscribe(() => {
    const snapshot = host.diagnostics.get();
    if (snapshot.status !== "stopping") return;
    for (const installation of snapshot.installations) {
      const lifetime = installation.lifetime;
      if (lifetime) phases.push(lifetime.phase, ...lifetime.children.map((child) => child.phase));
    }
  });
  await host.stop();
  expect(phases.length).toBeGreaterThan(0);
  expect(phases).not.toContain("active");
  expect(host.diagnostics.get().installations[0]?.lifetime).toBeUndefined();
});

it("projects Installation status from the same committed owner as Host diagnostics", async () => {
  const host = createHost();
  await installPlugin(host, { name: "audit.projection", setup() {} }, "owner");
  const installation = host.installation("owner")!;
  const observed: Array<readonly [string, string | undefined]> = [];
  using _eager = host.diagnostics.subscribe(() => {
    host.diagnostics.get();
  });
  using _subscription = host.diagnostics.subscribe(() => {
    observed.push([
      installation.status,
      host.diagnostics.get().installations.find((record) => record.id === installation.id)?.status,
    ]);
  });
  await host.start();
  await host.stop();
  expect(observed.length).toBeGreaterThan(0);
  for (const [own, aggregate] of observed) expect(aggregate).toBe(own);
});

it("keeps dependency and group membership committed while a Plan validates", async () => {
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const capability = service<number>("audit/readiness");
  const provider = definePlugin({
    name: "audit.provider",
    provides: { value: capability },
    setup: () => ({ value: 1 }),
  });
  const consumer = definePlugin({
    name: "audit.consumer",
    requires: { value: capability },
    setup() {},
  });
  await using host = createHost();
  const initial = host.change();
  const groupConsumers = initial.group("consumers");
  initial.group("empty", groupConsumers);
  initial.install("provider", { plugin: provider });
  initial.install("consumer", { plugin: consumer }, groupConsumers);
  await host.apply(await host.plan(initial));
  await host.start();
  const revision = host.stateRevision;
  const before = host.diagnostics.get();
  const change = host.change();
  change.replace(host.installation("provider")!, {
    plugin: definePlugin({
      ...provider,
      configuration: {
        "~standard": {
          version: 1,
          vendor: "audit",
          async validate(): Promise<{ value: void }> {
            entered.resolve();
            await resume.promise;
            return { value: undefined };
          },
        },
      },
    }),
  });
  const planning = host.plan(change);
  await entered.promise;
  expect(host.status).toBe("running");
  expect(host.stateRevision).toBe(revision);
  expect(host.diagnostics.get()).toBe(before);
  expect(await host.use(capability, (value) => value)).toBe(1);
  expect(host.group("empty")?.parentId).toBe("consumers");
  resume.resolve();
  const plan = await planning;
  expect(host.stateRevision).toBe(revision);
  expect(plan.report.impact.map(({ installation }) => installation)).toEqual([
    "provider",
    "consumer",
  ]);
  await host.apply(plan);
  expect(host.stateRevision).toBe(revision + 1);
});
