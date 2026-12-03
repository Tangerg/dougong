import { getEventListeners } from "node:events";
import { expect, it, vi } from "vitest";
import {
  createHost,
  definePlugin,
  event,
  extensionPoint,
  type Logger,
  service,
} from "../src/index";

it("exposes staging commands without granting access to committed Installation records", async () => {
  const host = createHost();
  const initial = host.change();
  initial.install(definePlugin({ name: "original", setup() {} }), { id: "original" });
  await host.apply(await host.plan(initial));
  const original = host.installation("original")!;
  const change = host.change();
  change.update(original, { configuration: undefined });
  expect("take" in change).toBe(false);
  expect(Object.isFrozen(change)).toBe(true);
  expect(original.status).toBe("stopped");
  const plan = await host.plan(change);
  expect("blockers" in plan.report).toBe(false);
  expect(await host.apply(plan)).toMatchObject({ affectedInstallations: ["original"] });
});

it("rejects creation in a subtree removed by the same change in either command order", async () => {
  const host = createHost();
  const initial = host.change();
  const groupParent = initial.group("parent");
  initial.group("existing", groupParent);
  await host.apply(await host.plan(initial));
  const parent = host.group("parent")!;
  const existing = host.group("existing")!;
  for (const removalFirst of [true, false]) {
    const change = host.change();
    if (removalFirst) change.removeGroup(parent);
    change.group("grandchild", existing);
    if (!removalFirst) change.removeGroup(parent);
    await expect(host.plan(change)).rejects.toMatchObject({ code: "CHANGE_CONFLICT" });
    expect(host.group("parent")).toBe(parent);
    expect(host.stateRevision).toBe(1);
  }
});

it("consumes an authorized Plan permanently invalidated by a new Contract kind before effects", async () => {
  const host = createHost();
  await host.start();
  const value = service<number>("authority/new-kind");
  const setup = vi.fn<() => { value: number }>(() => ({ value: 1 }));
  const change = host.change();
  const pending = change.install(definePlugin({ name: "provider", provides: { value }, setup }), {
    id: "provider",
  });
  const plan = await host.plan(change);
  host.contributions(extensionPoint(value.id));
  const signal = AbortSignal.any([new AbortController().signal]);
  await expect(host.apply(plan, signal)).rejects.toMatchObject({ code: "CONTRACT_CONFLICT" });
  expect(getEventListeners(signal, "abort")).toEqual([]);
  await expect(host.apply(plan)).rejects.toMatchObject({ code: "PLAN_CONSUMED" });
  expect(pending.status).toBe("removed");
  expect(host.stateRevision).toBe(plan.report.baseStateRevision);
  expect(setup).not.toHaveBeenCalled();
  await host.stop();
});

it("validates a candidate's own staged Contract kind even after a competing durable claim", async () => {
  const host = createHost();
  await host.start();
  const staged = event<void>("authority/staged-kind");
  const competing = extensionPoint<number>(staged.id);
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const change = host.change();
  change.install(
    definePlugin({
      name: "candidate",
      async setup({ events, contributions }) {
        events.on(staged, () => undefined);
        entered.resolve();
        await resume.promise;
        contributions.add(competing, "value", 1);
      },
    }),
    { id: "candidate" },
  );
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
  await host.stop();
});

it("provides callable logging methods without authority to retire the Instance logger", async () => {
  const output = vi.fn<Logger["info"]>();
  let logger!: Logger;
  const host = createHost({ log: output });
  const initial = host.change();
  initial.install(
    definePlugin({
      name: "logger",
      setup(context) {
        logger = context.logger;
        const { info } = logger;
        info("started", 1);
      },
    }),
    { id: "owner" },
  );
  await host.apply(await host.plan(initial));
  await host.start();
  expect(output).toHaveBeenCalledWith({
    level: "info",
    message: "started",
    instance: expect.objectContaining({ installationId: "owner" }),
    details: [1],
  });
  expect(Symbol.dispose in logger).toBe(false);
  await host.stop();
  expect(() => logger.info("late")).toThrowError(
    expect.objectContaining({ code: "LIFETIME_DISPOSED" }),
  );
});

it.each(["name", "groups", "installations"] as const)(
  "rejects an explicitly null %s rather than silently applying an empty/default Host",
  (field) => {
    expect(() => createHost({ [field]: null } as never)).toThrow(TypeError);
  },
);

it("gives application callbacks only their explicit context", async () => {
  const receivers: unknown[] = [];
  const report = function (this: unknown) {
    receivers.push(this);
  };
  const host = createHost({ onError: report, log: report });
  const initial = host.change();
  initial.install(
    definePlugin({
      name: "owner",
      setup: function (this: unknown, { logger }) {
        receivers.push(this);
        logger.info("ready");
      },
    }),
    { id: "owner" },
  );
  await host.apply(await host.plan(initial));
  using _subscription = host.diagnostics.subscribe(() => {
    throw new Error("subscriber failed");
  });
  await host.start();
  expect(receivers.length).toBeGreaterThan(1);
  expect(receivers.every((receiver) => receiver === undefined)).toBe(true);
  await host.stop();
});

it("rechecks durable Contract kinds before issuing a Plan after asynchronous validation", async () => {
  const host = createHost();
  const entered = Promise.withResolvers<void>();
  const resumed = Promise.withResolvers<void>();
  const shared = service<number>("issue/kind");
  const change = host.change();
  const candidate = change.install(
    definePlugin({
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
    { id: "claim", configuration: null },
  );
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
    const host = createHost();
    const initial = host.change();
    initial.install(definePlugin({ name: "old", setup() {} }), { id: "old" });
    await host.apply(await host.plan(initial));
    const old = host.installation("old");
    if (command === "change") await host.start();
    const change = host.change();
    change.install(plugin, { id: "candidate" });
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
    await host.stop();
  },
);

it("keeps the admitted log sink for both the original plugin and Host errors", async () => {
  const calls: string[] = [];
  const options = {
    log: ({ level }: { level: string }) => {
      calls.push(level);
    },
  };
  const host = createHost({ ...options });
  const initial = host.change();
  initial.install(
    definePlugin({
      name: "logging",
      setup({ logger, lifetime }) {
        logger.info("message");
        lifetime.spawn(() => {
          throw new Error("task");
        });
      },
    }),
    { id: "logging" },
  );
  await host.apply(await host.plan(initial));
  options.log = () => {
    calls.push("replacement");
  };
  await host.start();
  await host.stop();
  expect(calls).toEqual(["info", "error"]);
});
