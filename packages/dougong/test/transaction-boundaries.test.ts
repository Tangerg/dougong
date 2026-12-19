import { afterMilliseconds } from "../../../shared/test-support/deadline";
import { createCancellation } from "../src/index";
import { expect, it, vi } from "vitest";
import type { StandardSchemaV1 } from "@standard-schema/spec";
import { createHost, definePlugin, type PluginContext } from "../src";
import { event, extensionPoint, optional, service } from "dougong/contracts";
import { installPlugin, stagePlugin } from "../../../shared/test-support/plugins";
import { errorTree } from "../../../shared/test-support/error-tree";

it.each(["replace", "restore"] as const)(
  "publishes the entire %s before exposing the next Host revision",
  async (mode) => {
    await using host = createHost();
    const value = service<string>("transaction/value");
    const items = extensionPoint<string>("transaction/items");
    const provider = (name: string) => ({
      origin: { name },
      plugin: definePlugin({
        name,
        provides: { value },
        setup({ contributions }) {
          contributions.add(items, "item", name);
          if (name === "broken") throw new Error("failed candidate");
          return { value: name };
        },
      }),
    });
    const initial = host.change();
    const writer = initial.install("writer", provider("old"));
    await host.apply(await host.plan(initial));
    await host.start();
    const view = host.contributions(items);
    const before = view.get();
    const change = host.change();
    change.replace(writer, provider(mode === "replace" ? "new" : "broken"));
    const plan = await host.plan(change);
    let pending = true;
    const receipt = host
      .apply(plan)
      .catch((error: unknown) => error)
      .finally(() => {
        pending = false;
      });

    // Read at every yield, including any gap between writing the revision and notifying subscribers.
    while (pending && host.stateRevision === plan.report.baseStateRevision) {
      host.diagnostics.get();
      await Promise.resolve();
    }
    const expected = mode === "replace" ? "new" : "old";
    expect(host.diagnostics.get().stateRevision).toBe(host.stateRevision);
    expect(host.status).toBe("running");
    expect(plan.revisionSignal.aborted).toBe(true);
    expect(writer.origin).toEqual({ name: expected });
    expect(host.useSync(value, (current) => current)).toBe(expected);
    expect(view.get()).not.toBe(before);
    using contribution = view.retain(before[0]!)!;
    expect(contribution.value).toBe(expected);
    await expect(receipt).resolves.toMatchObject(
      mode === "replace"
        ? { stateRevision: host.stateRevision }
        : { details: { outcome: "restored" } },
    );
  },
);

it.each([false, true])(
  "preserves cleanup integrity across sibling failures (unclean: %s)",
  async (unclean) => {
    const starts = vi.fn<() => void>();
    const host = createHost();
    const initial = host.change();
    stagePlugin(initial, { name: "a", setup: starts });
    stagePlugin(initial, { name: "b", setup() {} });
    await host.apply(await host.plan(initial));
    await host.start();
    const changes = host.change();
    changes.replace(host.installation("a")!, {
      plugin: definePlugin({
        name: "a",
        setup(context) {
          if (unclean)
            context.lifetime.defer(() => {
              throw new Error("cleanup failed");
            });
          throw new Error("a failed");
        },
      }),
    });
    changes.replace(host.installation("b")!, {
      plugin: definePlugin({
        name: "b",
        setup() {
          throw new Error("b failed");
        },
      }),
    });
    const failure = await host.apply(await host.plan(changes)).catch((error: unknown) => error);
    expect(failure).toMatchObject({ details: { outcome: unclean ? "quarantined" : "restored" } });
    expect(
      errorTree(failure).flatMap((cause) => (cause instanceof Error ? [cause.message] : [])),
    ).toEqual(
      expect.arrayContaining(
        unclean ? ["a failed", "b failed", "cleanup failed"] : ["a failed", "b failed"],
      ),
    );
    expect(host.status).toBe(unclean ? "quarantined" : "running");
    expect(starts).toHaveBeenCalledTimes(unclean ? 1 : 2);
    const stopped = await host.stop().catch((error: unknown) => error);
    expect(stopped).toMatchObject(
      unclean
        ? { code: "HOST_QUARANTINED" }
        : { stateRevision: host.stateRevision, affectedInstallations: ["a", "b"] },
    );
  },
);

it("keeps old Lifetime capabilities during rejected candidate validation", async () => {
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const schema: StandardSchemaV1<boolean> = {
    "~standard": {
      version: 1,
      vendor: "test",
      async validate(value) {
        if (value === false) {
          entered.resolve();
          await resume.promise;
          return { issues: [{ message: "rejected" }] };
        }
        return { value: true };
      },
    },
  };
  const message = event<string>("message");
  const items = extensionPoint<string>("items");
  let retainedContext!: PluginContext<{}>;
  const stopped = vi.fn<() => void>();
  const host = createHost();
  const initial = host.change();
  stagePlugin(initial, {
    name: "a",
    setup(context) {
      retainedContext = context;
      retainedContext.lifetime.defer(stopped);
    },
  });
  initial.install("b", {
    plugin: definePlugin({ name: "b", configuration: schema, setup() {} }),
    configuration: true,
  });
  await host.apply(await host.plan(initial));
  await host.start();
  const retainedInstallation = host.installation("a")!;
  const changes = host.change();
  changes.remove(retainedInstallation);
  changes.configure(host.installation("b")!, false);
  const rejected = host.plan(changes).catch((error: unknown) => error);
  await entered.promise;
  try {
    expect(retainedContext.lifetime.signal.aborted).toBe(false);
    const listener = vi.fn<(payload: string) => void>();
    retainedContext.events.on(message, listener);
    retainedContext.contributions.add(items, "old", "running");
    await retainedContext.events.emit(message, "still alive");
    expect(listener).toHaveBeenCalledWith("still alive");
    expect(stopped).not.toHaveBeenCalled();
  } finally {
    resume.resolve();
  }
  expect(await rejected).toMatchObject({ code: "CONFIGURATION_INVALID" });
  expect(host.status).toBe("running");
  expect(retainedInstallation.status).toBe("running");
  expect(
    await host
      .contributions(items)
      .use({ installation: retainedInstallation.id, key: "old" }, (value) => value),
  ).toBe("running");
  await host.stop();
  await expect(retainedContext.events.emit(message, "too late")).rejects.toMatchObject({
    code: "LIFETIME_DISPOSED",
  });
  expect(() => retainedContext.events.on(message, () => undefined)).toThrow("closed");
  expect(() => retainedContext.contributions.add(items, "late", "no")).toThrow("closed");
});

it("keeps sync reads on unaffected providers and identifies restored publications after cancellation", async () => {
  const changing = service<number>("transition/changing");
  const stable = service<number>("transition/stable");
  const items = extensionPoint<string>("transition/items");
  const entered = Promise.withResolvers<void>();
  let generation = 0;
  await using host = createHost();
  const initial = host.change();
  stagePlugin(initial, {
    name: "changing",
    provides: { changing },
    setup({ contributions }) {
      contributions.add(items, "command", "original");
      return { changing: ++generation };
    },
  });
  stagePlugin(initial, {
    name: "stable",
    provides: { stable },
    setup({ contributions }) {
      contributions.add(items, "command", "unaffected");
      return { stable: 7 };
    },
  });
  await host.apply(await host.plan(initial));
  await host.start();
  const view = host.contributions(items);
  const before = view.get();
  const original = before.find((entry) => entry.installation === "changing")!;
  const unaffected = before.find((entry) => entry.installation === "stable")!;
  const change = host.change();
  change.replace(host.installation("changing")!, {
    plugin: definePlugin({
      name: "candidate",
      provides: { changing },
      async setup({ contributions, lifetime }) {
        contributions.add(items, "command", "draft");
        entered.resolve();
        await new Promise<void>((resolve) => lifetime.signal.onAbort(() => resolve()));
        return { changing: 99 };
      },
    }),
  });
  const controller = createCancellation();
  const pending = host.apply(await host.plan(change), controller.signal);
  await entered.promise;
  try {
    expect(view.get()).toBe(before);
    expect(view.retain(original)).toBeUndefined();
    expect(host.useSync(stable, (current) => current)).toBe(7);
    expect(() => host.useSync(optional(changing), () => 0)).toThrow(
      expect.objectContaining({ code: "SERVICE_UNAVAILABLE" }),
    );
  } finally {
    controller.abort();
    await expect(pending).rejects.toMatchObject({ details: { outcome: "restored" } });
  }
  expect(host.useSync(changing, (current) => current)).toBe(2);
  expect(view.get()).toHaveLength(2);
  expect(view.get()).toContain(unaffected);
  using restored = view.retain(original)!;
  expect(restored.entry).not.toBe(original);
  expect(restored.entry).toEqual(original);
  expect(restored.value).toBe("original");
});

it.each(["cleanup", "restore", "stop"] as const)(
  "quarantines the entire execution graph after %s cannot establish safe ownership",
  async (mode) => {
    const value = service<number>("value");
    const entered = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    let failing = false;
    const provider = definePlugin({
      name: "provider",
      provides: { value },
      setup: () => ({ value: 1 }),
    });
    const host = createHost();
    const initial = host.change();
    initial.install("provider", { plugin: provider });
    stagePlugin(initial, {
      name: "consumer",
      requires: { value },
      async setup(context) {
        const unclean = failing && mode === "cleanup";
        context.lifetime.defer(async () => {
          if (failing && mode === "stop") {
            entered.resolve();
            await resume.promise;
            throw new Error("stop failed");
          }
          if (unclean) throw new Error("cleanup failed");
        });
        if (failing && mode !== "stop") {
          entered.resolve();
          await resume.promise;
          throw new Error("consumer failed");
        }
      },
    });
    stagePlugin(initial, { name: "unrelated", setup() {} });
    await host.apply(await host.plan(initial));
    await host.start();
    failing = true;
    const changes = host.change();
    changes.replace(host.installation("provider")!, { plugin: provider });
    const rejected = host.apply(await host.plan(changes)).catch((error: unknown) => error);
    await entered.promise;
    expect(host.status).toBe("changing");
    resume.resolve();
    expect(await rejected).toMatchObject({
      code: "HOST_QUARANTINED",
      details: { outcome: "quarantined" },
    });
    expect(host.status).toBe("quarantined");
    expect(
      host.diagnostics
        .get()
        .installations.every((installation) => installation.status === "quarantined"),
    ).toBe(true);
    await expect(host.use(value, (current) => current)).rejects.toMatchObject({
      code: "HOST_QUARANTINED",
    });
    expect(() => host.useSync(optional(value), () => 0)).toThrow(
      expect.objectContaining({ code: "HOST_QUARANTINED" }),
    );
    failing = false;
    await expect(host.start()).rejects.toMatchObject({ code: "HOST_QUARANTINED" });
  },
);

it("retains a Group's committed first change while a subsequent candidate rolls back", async () => {
  await using host = createHost();
  await host.start();
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const first = host.change();
  const group = first.group("new");
  first.install(
    "first",
    {
      plugin: definePlugin({
        name: "first",
        async setup() {
          entered.resolve();
          await resume.promise;
        },
      }),
    },
    group,
  );
  const applying = host.apply(await host.plan(first));
  await entered.promise;
  expect(host.group("new")).toBeUndefined();
  expect(host.installation("first")).toBeUndefined();
  resume.resolve();
  await applying;
  const revision = host.stateRevision;
  const second = host.change();
  second.install(
    "second",
    {
      plugin: definePlugin({
        name: "second",
        setup() {
          throw new Error("second failed");
        },
      }),
    },
    group,
  );
  await expect(host.apply(await host.plan(second))).rejects.toMatchObject({
    cause: { message: "second failed" },
    details: { outcome: "restored" },
  });
  expect(host.group("new")).toBe(group);
  expect(host.installation("first")?.status).toBe("running");
  expect(host.installation("second")).toBeUndefined();
  expect(host.stateRevision).toBe(revision + 1);
});

it.each(["install", "create", "remove"] as const)(
  "rejects concurrent child %s execution and then rejects its stale base revision",
  async (kind) => {
    await using host = createHost();
    const initial = host.change();
    const groupParent = initial.group("parent");
    initial.group("child", groupParent);
    await host.apply(await host.plan(initial));
    await host.start();
    const entered = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const blocking = host.change();
    stagePlugin(blocking, {
      name: "blocker",
      async setup() {
        entered.resolve();
        await resume.promise;
      },
    });
    const applying = host.apply(await host.plan(blocking));
    await entered.promise;
    const child = host.group("child")!;
    const pending = host.change();
    const plugin = definePlugin({ name: "dynamic", setup() {} });
    if (kind === "install") pending.install("dynamic", { plugin }, child);
    else if (kind === "create") {
      const nested = pending.group("nested", child);
      pending.install("dynamic", { plugin }, nested);
    } else pending.removeGroup(child);
    const plan = await host.plan(pending);
    await expect(host.apply(plan)).rejects.toMatchObject({
      code: "HOST_BUSY",
      details: { outcome: "rejected" },
    });
    expect(host.group("child")).toBe(child);
    resume.resolve();
    await applying;
    await expect(host.apply(plan)).rejects.toMatchObject({
      code: "PLAN_STALE",
      details: { outcome: "rejected" },
    });
    expect(host.group("child")).toBe(child);
    expect(host.group("nested")).toBeUndefined();
    expect(host.installation("dynamic")).toBeUndefined();
  },
);

it("rejects a concurrent start and preserves quarantined ownership after the active attempt fails", async () => {
  const value = service<number>("queued/value");
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const provider = definePlugin({
    name: "provider",
    provides: { value },
    setup: () => ({ value: 1 }),
  });
  let attempts = 0;
  const host = createHost();
  const initial = host.change();
  initial.install("provider", { plugin: provider });
  stagePlugin(initial, {
    name: "consumer",
    requires: { value },
    async setup(context) {
      if (++attempts !== 2) return;
      context.lifetime.defer(() => {
        throw new Error("cleanup failed");
      });
      entered.resolve();
      await resume.promise;
      throw new Error("setup failed");
    },
  });
  await host.apply(await host.plan(initial));
  await host.start();
  const change = host.change();
  change.replace(host.installation("provider")!, { plugin: provider });
  const changed = host.apply(await host.plan(change)).catch((error: unknown) => error);
  await entered.promise;
  await expect(host.start()).rejects.toMatchObject({ code: "HOST_BUSY" });
  resume.resolve();
  expect(await changed).toMatchObject({ code: "HOST_QUARANTINED" });
  await expect(host.start()).rejects.toMatchObject({ code: "HOST_QUARANTINED" });
  expect(host.status).toBe("quarantined");
  expect(attempts).toBe(2);
});

it("reports late setup failure and refreshes unresolved ownership after the deadline", async () => {
  const lateFailure = new Error("late setup failure");
  const resume = Promise.withResolvers<void>();
  const finished = Promise.withResolvers<void>();
  const report = vi.fn<(error: unknown) => void>();
  const host = createHost({ shutdownDeadline: afterMilliseconds(5), onError: report });
  const initial = host.change();
  stagePlugin(
    initial,
    {
      name: "deadline.first",
      setup() {
        throw new Error("first setup failure");
      },
    },
    "first",
  );
  stagePlugin(
    initial,
    {
      name: "deadline.late",
      async setup() {
        try {
          await resume.promise;
          throw lateFailure;
        } finally {
          finished.resolve();
        }
      },
    },
    "late",
  );
  await host.apply(await host.plan(initial));
  await expect(host.start()).rejects.toMatchObject({ code: "HOST_QUARANTINED" });
  const before = host.diagnostics.get();
  expect(before.unresolved.find((record) => record.installation === "late")?.lifetime.tasks).toBe(
    1,
  );
  resume.resolve();
  await finished.promise;
  await new Promise((resolve) => setTimeout(resolve, 0));
  const after = host.diagnostics.get();
  expect(report).toHaveBeenCalledExactlyOnceWith(lateFailure);
  expect(after).not.toBe(before);
  expect(after.stateRevision).toBe(before.stateRevision);
  expect(after.status).toBe("quarantined");
  expect(after.unresolved.some((record) => record.installation === "late")).toBe(false);
});

it("validates the first declaration in its Plan and starts from the committed output", async () => {
  await using host = createHost();
  const validate = vi.fn<() => { value: number }>(() => ({ value: 42 }));
  const received: number[] = [];
  const plugin = definePlugin({
    name: "validation.first",
    configuration: { "~standard": { version: 1, vendor: "test", validate } },
    setup(_context, value) {
      received.push(value);
    },
  });
  const initial = host.change();
  const installation = initial.install("owner", { plugin, configuration: 7 });
  const plan = await host.plan(initial);
  expect(validate).toHaveBeenCalledOnce();
  expect(host.installation("owner")).toBeUndefined();
  await host.apply(plan);
  expect(host.installation("owner")).toBe(installation);
  expect(received).toEqual([]);
  await host.start();
  await host.stop();
  await host.start();
  expect(received).toEqual([42, 42]);
  expect(validate).toHaveBeenCalledOnce();
});

it("consumes a stale Plan and detaches the Installation identities it can no longer commit", async () => {
  await using host = createHost();
  const change = host.change();
  const candidate = change.install("candidate", {
    plugin: definePlugin({ name: "plan.stale-candidate", setup() {} }),
  });
  const plan = await host.plan(change);
  await host.start();
  expect(candidate.status).toBe("removed");
  await expect(host.apply(plan)).rejects.toMatchObject({ code: "PLAN_STALE" });
  expect(host.installation("candidate")).toBeUndefined();
  await expect(host.apply(plan)).rejects.toMatchObject({ code: "PLAN_CONSUMED" });
});

it.each([false, true])(
  "rejects validation that outlives its base state (quarantine: %s)",
  async (quarantine) => {
    const validating = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const host = createHost();
    await installPlugin(host, {
      name: "owner",
      setup({ lifetime }) {
        if (quarantine)
          lifetime.defer(() => {
            throw new Error("unclean");
          });
      },
    });
    await host.start();
    const revision = host.stateRevision;
    const change = host.change();
    const candidate = change.install("candidate", {
      plugin: definePlugin({
        name: "candidate",
        configuration: {
          "~standard": {
            version: 1,
            vendor: "test",
            async validate() {
              validating.resolve();
              await finish.promise;
              return { value: null };
            },
          },
        },
        setup() {},
      }),
      configuration: null,
    });
    const unpublished = host.change().install("draft", {
      plugin: definePlugin({ name: "draft", setup() {} }),
    });
    const observer = await host.plan(host.change());
    let statuses: string[] | undefined;
    observer.revisionSignal.onAbort(() => {
      statuses = [candidate.status, unpublished.status];
    });
    const planning = host.plan(change);
    await validating.promise;
    await host.stop().catch((error: unknown) => {
      if (!quarantine) throw error;
    });
    finish.resolve();
    await expect(planning).rejects.toMatchObject(
      quarantine
        ? { code: "HOST_QUARANTINED", details: { stateRevision: host.stateRevision } }
        : {
            code: "PLAN_STALE",
            details: { expectedRevision: revision, stateRevision: host.stateRevision },
          },
    );
    expect(statuses).toEqual(["removed", quarantine ? "removed" : "pending"]);
    expect(candidate.status).toBe("removed");
  },
);

it.each([false, true])(
  "retires caller-scoped validation immediately when its revision ends (quarantine: %s)",
  async (quarantine) => {
    const entered = Promise.withResolvers<void>();
    const blocked = Promise.withResolvers<void>();
    const later = vi.fn<() => { value: null }>(() => ({ value: null }));
    const host = createHost();
    await installPlugin(host, {
      name: "owner",
      setup({ lifetime }) {
        if (quarantine)
          lifetime.defer(() => {
            throw new Error("cleanup failed");
          });
      },
    });
    await host.start();
    const change = host.change();
    for (const [id, validate] of [
      [
        "blocked",
        async () => {
          entered.resolve();
          await blocked.promise;
          return { value: null };
        },
      ],
      ["later", later],
    ] as const) {
      change.install(id, {
        plugin: definePlugin({
          name: id,
          configuration: { "~standard": { version: 1, vendor: "test", validate } },
          setup() {},
        }),
        configuration: null,
      });
    }
    const reason = vi.fn<(error: unknown) => void>();
    const caller = createCancellation();
    const done = host.plan(change, caller.signal).then(() => {
      throw new Error("Obsolete plan issued");
    }, reason);
    try {
      await entered.promise;
      await Promise.allSettled([host.stop()]);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(reason).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ code: quarantine ? "HOST_QUARANTINED" : "PLAN_STALE" }),
      );
      expect(caller.signal.aborted).toBe(false);
    } finally {
      blocked.resolve();
      await done;
    }
    expect(later).not.toHaveBeenCalled();
  },
);

it.each([false, true])(
  "retires only the cancelled planning request (pre-aborted: %s)",
  async (early) => {
    const blocked = Promise.withResolvers<{ value: null }>();
    const entered = Promise.withResolvers<void>();
    const validate = vi.fn<() => Promise<{ value: null }>>(() => {
      entered.resolve();
      return blocked.promise;
    });
    const host = createHost();
    const controller = createCancellation();
    const change = host.change();
    const pending = change.install("blocked", {
      plugin: definePlugin({
        name: "blocked",
        configuration: { "~standard": { version: 1, vendor: "test", validate } },
        setup() {},
      }),
      configuration: null,
    });
    const reason = new Error("caller withdrew");
    const stateRevision = host.stateRevision;
    const other = await host.plan(host.change());
    if (early) controller.abort(reason);
    const outcome = vi.fn<(error: unknown) => void>();
    const done = host.plan(change, controller.signal).then(() => outcome("issued"), outcome);
    try {
      if (!early) {
        await entered.promise;
        controller.abort(reason);
      }
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(outcome).toHaveBeenCalledExactlyOnceWith(reason);
      expect(validate).toHaveBeenCalledTimes(early ? 0 : 1);
      expect(pending.status).toBe("removed");
      expect(host.stateRevision).toBe(stateRevision);
      await expect(host.apply(other)).resolves.toMatchObject({ stateRevision });
    } finally {
      blocked.resolve({ value: null });
      await done;
    }
  },
);

it("ends caller cancellation authority when the Host issues its Plan", async () => {
  const controller = createCancellation();
  const host = createHost();
  const change = host.change();
  const pending = change.install("issued", {
    plugin: definePlugin({ name: "issued", setup() {} }),
  });
  const plan = await host.plan(change, controller.signal);
  controller.abort();
  await host.apply(plan);
  expect(host.installation("issued")).toBe(pending);
});

it("opens contribution publication before announcing an admitted transition to observers", async () => {
  const point = extensionPoint<number>("publication/at-ingress");
  let changeContributions!: () => void;
  const entered = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  await using host = createHost();
  await installPlugin(host, {
    name: "owner",
    setup({ contributions }) {
      const current = contributions.add(point, "current", 0);
      changeContributions = () => {
        current.update(2);
        contributions.add(point, "later", 1);
      };
    },
  });
  await host.start();
  const view = host.contributions(point);
  const before = view.get();
  const change = host.change();
  stagePlugin(change, {
    name: "joining",
    async setup() {
      entered.resolve();
      await finish.promise;
    },
  });
  const plan = await host.plan(change);
  let added = false;
  const watching = host.diagnostics.subscribe(() => {
    if (host.status === "changing" && !added) {
      added = true;
      changeContributions();
    }
  });
  const applying = host.apply(plan);
  try {
    await entered.promise;
    expect(added).toBe(true);
    expect(view.get()).toBe(before);
    await expect(
      view.use({ installation: "owner", key: "current" }, (value) => value),
    ).resolves.toBe(0);
    using lease = view.retain({ installation: "owner", key: "current" });
    expect(lease?.value).toBe(0);
    await expect(
      view.use({ installation: "owner", key: "later" }, (value) => value),
    ).rejects.toMatchObject({
      code: "CONTRIBUTION_UNAVAILABLE",
    });
  } finally {
    watching[Symbol.dispose]();
    finish.resolve();
    await applying;
  }
  expect(view.get()).toEqual([
    { installation: "owner", key: "current" },
    { installation: "owner", key: "later" },
  ]);
  await expect(view.use({ installation: "owner", key: "current" }, (value) => value)).resolves.toBe(
    2,
  );
});

it("keeps the revision authority's shared rejection stable across planning callers", async () => {
  const host = createHost();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let validating = 0;
  const plugin = definePlugin({
    name: "waiting",
    configuration: {
      "~standard": {
        version: 1,
        vendor: "test",
        async validate() {
          if (++validating === 2) entered.resolve();
          await release.promise;
          return { value: null };
        },
      },
    },
    setup() {},
  });
  const plan = (id: string) => {
    const change = host.change();
    change.install(id, { plugin, configuration: null });
    return host.plan(change);
  };
  const first = plan("first").catch((error: Error) => {
    Reflect.set(error, "code", "APPLICATION_FAILURE");
    Reflect.set(error, "details", {});
  });
  const second = plan("second").catch((reason: unknown) => reason);
  try {
    await entered.promise;
    await host.start();
    await first;
    expect(await second).toMatchObject({
      code: "PLAN_STALE",
      details: { outcome: "rejected", expectedRevision: 0, stateRevision: 1 },
    });
  } finally {
    release.resolve();
    await host.stop();
  }
});

it("records a failed startup without advancing the committed revision", async () => {
  const failure = new Error("broken setup");
  const host = createHost();
  await installPlugin(
    host,
    {
      name: "transaction.broken-startup",
      setup() {
        throw failure;
      },
    },
    "broken",
  );
  const change = host.change();
  stagePlugin(change, { name: "transaction.planned", setup() {} }, "planned");
  const plan = await host.plan(change);
  const revision = host.stateRevision;
  await expect(host.start()).rejects.toMatchObject({
    code: "TRANSITION_FAILED",
    cause: failure,
    details: { outcome: "restored", stateRevision: revision },
  });
  expect(host.status).toBe("stopped");
  expect(host.stateRevision).toBe(revision);
  expect(host.diagnostics.get().error).toMatchObject({ message: "broken setup" });
  await expect(host.apply(plan)).resolves.toMatchObject({ stateRevision: revision + 1 });
  expect(host.diagnostics.get().error).toBeUndefined();
});
