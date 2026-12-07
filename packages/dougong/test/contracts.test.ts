import { expect, it, vi } from "vitest";
import { installPlugin, stagePlugin } from "../../../shared/test-support/plugins";
import {
  createHost,
  definePlugin,
  event,
  extensionPoint,
  optional,
  type PluginContext,
  service,
} from "../src/index";

it("rejects empty and padded contract identities at declaration", () => {
  expect(() => service(" ")).toThrow(TypeError);
  expect(() => service(" app/theme ")).toThrow(TypeError);
});

it("keeps the shared service identity when a consumer makes its requirement optional", () => {
  const token = service<string>("app/theme");
  const requirement = optional(token);

  expect(Reflect.set(token, "id", "app/other")).toBe(false);
  expect(requirement.service).toEqual(token);
  expect(token.kind).toBe("service");
  expect(() => optional(event("app/changed") as never)).toThrow(TypeError);
});

it("captures a service declaration without retaining or reading application-only fields", () => {
  const token = service<number>("app/reader");
  const input = {
    ...token,
    label: "Reader",
    get service(): never {
      throw new Error("Only optional requirements have a service");
    },
  };
  const plugin = definePlugin({ name: "reader", requires: { input }, setup() {} });
  expect(plugin.requires?.input).toEqual({ id: token.id, kind: token.kind });
});

it("owns frozen Contract identities after normalizing structural declarations", async () => {
  const mutable = { id: "boundary.value", kind: "service" as const };
  const optionalToken = {
    kind: "optional" as const,
    service: { id: "boundary.optional", kind: "service" as const },
  };
  const provider = definePlugin({
    name: "boundary.provider",
    provides: { value: mutable as ReturnType<typeof service<number>> },
    setup: () => ({ value: 7 }),
  });
  let received: unknown;
  const consumer = definePlugin({
    name: "boundary.consumer",
    requires: {
      value: mutable as ReturnType<typeof service<number>>,
      maybe: optionalToken as ReturnType<typeof optional<number>>,
    },
    setup(context) {
      received = [context.dependencies.value, context.dependencies.maybe];
    },
  });
  mutable.id = "mutated";
  optionalToken.service.id = "also-mutated";
  await using host = createHost();
  const initial = host.change();
  initial.install("provider", { plugin: provider });
  initial.install("consumer", { plugin: consumer });
  await host.apply(await host.plan(initial));
  await host.start();
  expect(await host.use(service<number>("boundary.value"), (value) => value)).toBe(7);
  expect(received).toEqual([7, undefined]);
  expect(consumer.requires?.maybe.service.id).toBe("boundary.optional");
  expect(Object.isFrozen(consumer.requires?.maybe.service)).toBe(true);
  expect(Object.isFrozen(mutable)).toBe(false);
});

it("captures ContributionStore identity independently of a mutable input token", async () => {
  const original = extensionPoint<number>("owned/items");
  const mutable = { ...original };
  let retainedContext!: PluginContext<{}>;
  await using host = createHost();
  await installPlugin(
    host,
    {
      name: "owned.contributor",
      setup(context) {
        retainedContext = context;
      },
    },
    "owner",
  );
  await host.start();
  const first = retainedContext.contributions.add(mutable, "first", 1);
  mutable.id = "owned/changed";
  first[Symbol.dispose]();
  const second = retainedContext.contributions.add(original, "second", 2);
  expect(await host.contributions(original).use("owner/second", (value) => [value])).toEqual([2]);
  second[Symbol.dispose]();
});

it("validates a candidate's own staged Contract kind even after a competing durable claim", async () => {
  await using host = createHost();
  await host.start();
  const staged = event<void>("authority/staged-kind");
  const competing = extensionPoint<number>(staged.id);
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const change = host.change();
  stagePlugin(change, {
    name: "candidate",
    async setup({ events, contributions }) {
      events.on(staged, () => undefined);
      entered.resolve();
      await resume.promise;
      contributions.add(competing, "value", 1);
    },
  });
  const applying = host.apply(await host.plan(change)).catch((error: unknown) => error);
  await entered.promise;
  const view = host.contributions(competing);
  resume.resolve();
  expect(await applying).toMatchObject({
    code: "TRANSITION_FAILED",
    details: { phase: "prepare", outcome: "restored" },
    cause: { code: "CONTRACT_CONFLICT" },
  });
  expect(host.status).toBe("running");
  expect(view.get().length).toBe(0);
});

it("rechecks durable Contract kinds before issuing a Plan after asynchronous validation", async () => {
  const host = createHost();
  const entered = Promise.withResolvers<void>();
  const resumed = Promise.withResolvers<void>();
  const shared = service<number>("issue/kind");
  const change = host.change();
  const candidate = change.install("claim", {
    plugin: definePlugin({
      name: "claim",
      configuration: {
        "~standard": {
          version: 1,
          vendor: "fixture",
          async validate() {
            entered.resolve();
            await resumed.promise;
            return { value: null };
          },
        },
      },
      provides: { shared },
      setup: () => ({ shared: 1 }),
    }),
    configuration: null,
  });
  const planning = host.plan(change);
  await entered.promise;
  host.contributions(extensionPoint(shared.id));
  resumed.resolve();
  await expect(planning).rejects.toMatchObject({ code: "CONTRACT_CONFLICT" });
  expect(candidate.status).toBe("removed");
  expect(host.stateRevision).toBe(0);
});

it.each(["start", "change"] as const)(
  "restores %s when a staged Contract loses admission before publication",
  async (command) => {
    const token = event<void>("commit/kind");
    const entered = Promise.withResolvers<void>();
    const resumed = Promise.withResolvers<void>();
    const released = vi.fn<() => void>();
    const plugin = definePlugin({
      name: "candidate",
      async setup({ events, lifetime }) {
        events.on(token, () => undefined);
        lifetime.defer(released);
        entered.resolve();
        await resumed.promise;
      },
    });
    await using host = createHost();
    await installPlugin(host, { name: "old", setup() {} });
    const old = host.installation("old");
    if (command === "change") await host.start();
    const change = host.change();
    change.install("candidate", { plugin });
    const plan = await host.plan(change);
    if (command === "start") await host.apply(plan);
    const executing = command === "start" ? host.start() : host.apply(plan);
    await entered.promise;
    host.contributions(extensionPoint(token.id));
    resumed.resolve();
    await expect(executing).rejects.toMatchObject({
      code: "TRANSITION_FAILED",
      cause: { code: "CONTRACT_CONFLICT" },
      details: { outcome: "restored", phase: "prepare" },
    });
    expect(host.status).toBe(command === "start" ? "stopped" : "running");
    expect(host.installation("old")).toBe(old);
    expect(released).toHaveBeenCalledTimes(1);
  },
);

it.each(["event", "contribution"] as const)(
  "does not reserve a contract kind when an invalid %s registration is rejected",
  async (kind) => {
    let retainedContext!: PluginContext<{}>;
    await using host = createHost();
    await installPlugin(host, {
      name: "owner",
      setup(context) {
        retainedContext = context;
      },
    });
    await host.start();
    const id = "authority/unclaimed";
    const notice = event<void>(id);
    const commands = extensionPoint<number>(id);
    const invalid =
      kind === "event"
        ? () => retainedContext.events.on(notice, null as never)
        : () => retainedContext.contributions.add(commands, "", 0);
    const valid =
      kind === "event"
        ? () => retainedContext.contributions.add(commands, "entry", 1)
        : () => retainedContext.events.on(notice, () => undefined);
    expect(invalid).toThrow(TypeError);
    expect(valid).not.toThrow();
  },
);
