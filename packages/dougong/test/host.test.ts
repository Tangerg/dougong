import { describe, expect, it, vi } from "vitest";
import {
  createResourceAuthority,
  createHost,
  definePlugin,
  service,
  optional,
  extensionPoint,
  event,
  type Host,
  type AnyPlugin,
  type Service,
  type PluginContext,
  type HostLogRecord,
  type EventOperations,
  type Resource,
} from "../src/index";

const resourceAuthority = createResourceAuthority();

const value = service<number>("host/value");
const output = service<number>("host/output");
const provider = (number: number, setup?: () => void) =>
  definePlugin({
    name: "provider",
    provides: { value },
    setup() {
      setup?.();
      return { value: number };
    },
  });
async function replace(host: Host, id: string, plugin: AnyPlugin) {
  const change = host.change();
  change.update(host.installation(id)!, { plugin });
  return host.apply(await host.plan(change));
}
async function read<T>(host: Host, token: Service<T>) {
  return host.use(token, (item) => item);
}

describe("Host execution", () => {
  it("constructs inert declarations, starts in dependency order and stops in reverse", async () => {
    const steps: string[] = [];
    const valueProvider = definePlugin({
      name: "a",
      provides: { value },
      setup({ lifetime }) {
        steps.push("a");
        lifetime.defer(() => {
          steps.push("-a");
        });
        return { value: 4 };
      },
    });
    const outputProvider = definePlugin({
      name: "b",
      requires: { value },
      provides: { output },
      setup({ dependencies, lifetime }) {
        steps.push("b");
        lifetime.defer(() => {
          steps.push("-b");
        });
        return { output: dependencies.value * 2 };
      },
    });
    const host = createHost({
      resourceAuthority,
      installations: [
        { id: "b", plugin: outputProvider },
        { id: "a", plugin: valueProvider },
      ],
    });
    expect(steps).toEqual([]);
    expect(host.status).toBe("stopped");
    await expect(read(host, output)).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    await host.start();
    expect((await read(host, output)).value).toBe(8);
    expect(steps).toEqual(["a", "b"]);
    await host.stop();
    expect(steps).toEqual(["a", "b", "-b", "-a"]);
    expect(host.installation("a")?.status).toBe("stopped");
    expect(host.diagnostics.get().installations).toHaveLength(2);
    const revision = host.stateRevision;
    await host.stop();
    expect(host.stateRevision).toBe(revision);
    await host.start();
    const running = host.stateRevision;
    await host.start();
    expect(host.stateRevision).toBe(running);
    await host[Symbol.asyncDispose]();
  });

  it("prepares independent providers concurrently", async () => {
    const gate = Promise.withResolvers<void>();
    let entered = 0;
    const make = (name: string) =>
      definePlugin({
        name,
        async setup() {
          entered++;
          await gate.promise;
        },
      });
    const host = createHost({
      resourceAuthority,
      installations: [
        { id: "a", plugin: make("a") },
        { id: "b", plugin: make("b") },
      ],
    });
    const starting = host.start();
    await vi.waitFor(() => expect(entered).toBe(2));
    gate.resolve();
    await starting;
    await host.stop();
  });

  it("cancels and joins sibling preparation after a failure", async () => {
    const entered = Promise.withResolvers<void>();
    const completed = vi.fn<() => void>();
    const host = createHost({
      resourceAuthority,
      installations: [
        {
          id: "waiter",
          plugin: definePlugin({
            name: "waiter",
            async setup({ lifetime }) {
              entered.resolve();
              await new Promise<void>((resolve) =>
                lifetime.signal.addEventListener("abort", () => resolve(), { once: true }),
              );
              completed();
            },
          }),
        },
        {
          id: "failure",
          plugin: definePlugin({
            name: "failure",
            async setup() {
              await entered.promise;
              throw new Error("broken");
            },
          }),
        },
      ],
    });
    await expect(host.start()).rejects.toMatchObject({ details: { outcome: "restored" } });
    expect(completed).toHaveBeenCalledOnce();
    expect(host.status).toBe("stopped");
  });

  it("allows dependency aliases that match framework capability names", async () => {
    const consumer = definePlugin({
      name: "consumer",
      requires: { lifetime: value },
      provides: { output },
      setup({ dependencies, lifetime }) {
        expect(lifetime.signal.aborted).toBe(false);
        return { output: dependencies.lifetime };
      },
    });
    const host = createHost({
      resourceAuthority,
      installations: [
        { id: "provider", plugin: provider(3) },
        { id: "consumer", plugin: consumer },
      ],
    });
    await host.start();
    expect((await read(host, output)).value).toBe(3);
    await host.stop();
  });

  it("rebuilds only changed providers and their transitive consumers", async () => {
    const count = { provider: 0, consumer: 0, other: 0 };
    const consumer = definePlugin({
      name: "consumer",
      requires: { value },
      provides: { output },
      setup({ dependencies }) {
        count.consumer++;
        return { output: dependencies.value + 1 };
      },
    });
    const other = definePlugin({
      name: "other",
      setup() {
        count.other++;
      },
    });
    const host = createHost({
      resourceAuthority,
      installations: [
        { id: "provider", plugin: provider(1, () => count.provider++) },
        { id: "consumer", plugin: consumer },
        { id: "other", plugin: other },
      ],
    });
    await host.start();
    const change = host.change();
    change.update(host.installation("provider")!, { plugin: provider(2, () => count.provider++) });
    const plan = await host.plan(change);
    expect(plan.report.affectedInstallations).toEqual(["provider", "consumer"]);
    expect(plan.report.reasons).toContainEqual({
      installation: "consumer",
      kind: "providerChanged",
      contract: value.id,
      provider: "provider",
      previousProvider: "provider",
    });
    expect(host.explain("missing")).toEqual([]);
    expect(host.explain("provider")).toEqual([]);
    expect(host.explain("consumer")).toEqual([
      { installation: "consumer", contract: value.id, optional: false, provider: "provider" },
    ]);
    await host.apply(plan);
    expect(count).toEqual({ provider: 2, consumer: 2, other: 1 });
    expect((await read(host, output)).value).toBe(3);
    await host.stop();
  });

  it("rebinds optional dependencies on provider appearance and removal", async () => {
    const consumer = definePlugin({
      name: "optional",
      requires: { value: optional(value) },
      provides: { output },
      setup({ dependencies }) {
        return { output: dependencies.value ?? 0 };
      },
    });
    const host = createHost({
      resourceAuthority,
      installations: [{ id: "consumer", plugin: consumer }],
    });
    await host.start();
    expect((await read(host, output)).value).toBe(0);
    const add = host.change();
    const installed = add.install(provider(5), { id: "provider" });
    await host.apply(await host.plan(add));
    expect((await read(host, output)).value).toBe(5);
    const remove = host.change();
    remove.remove(installed);
    await host.apply(await host.plan(remove));
    expect((await read(host, output)).value).toBe(0);
    expect((await host.use(optional(value), (result) => result)).value).toBeUndefined();
    expect(installed.status).toBe("removed");
    await host.stop();
  });

  it("rejects conflicts, missing providers, cycles and cross-kind identities before setup", async () => {
    const setup = vi.fn<() => void>();
    const missing = definePlugin({ name: "missing", requires: { value }, setup });
    expect(() =>
      createHost({ resourceAuthority, installations: [{ id: "missing", plugin: missing }] }),
    ).toThrowError(expect.objectContaining({ code: "SERVICE_MISSING" }));
    expect(() =>
      createHost({
        resourceAuthority,
        installations: [
          { id: "a", plugin: provider(1) },
          { id: "b", plugin: provider(2) },
        ],
      }),
    ).toThrowError(expect.objectContaining({ code: "SERVICE_CONFLICT" }));
    const valueProvider = definePlugin({
      name: "a",
      requires: { output },
      provides: { value },
      setup: () => ({ value: 1 }),
    });
    const outputProvider = definePlugin({
      name: "b",
      requires: { value },
      provides: { output },
      setup: () => ({ output: 1 }),
    });
    expect(() =>
      createHost({
        resourceAuthority,
        installations: [
          { id: "a", plugin: valueProvider },
          { id: "b", plugin: outputProvider },
        ],
      }),
    ).toThrowError(expect.objectContaining({ code: "SERVICE_CYCLE" }));
    const host = createHost({ resourceAuthority });
    host.contributions(extensionPoint(value.id));
    const change = host.change();
    change.install(provider(1), { id: "a" });
    await expect(host.plan(change)).rejects.toMatchObject({ code: "CONTRACT_CONFLICT" });
    expect(setup).not.toHaveBeenCalled();
  });

  it("publishes a whole multi-layer candidate only after every setup succeeds", async () => {
    const ping = event<void>("host/ping");
    const sender = service<{ send(): Promise<void> }>("host/sender");
    const received = vi.fn<() => void>();
    const entered = Promise.withResolvers<void>(),
      gate = Promise.withResolvers<void>();
    const emitter = definePlugin({
      name: "emitter",
      provides: { sender },
      setup({ events }) {
        return { sender: { send: () => events.emit(ping, undefined) } };
      },
    });
    const host = createHost({
      resourceAuthority,
      installations: [{ id: "emitter", plugin: emitter }],
    });
    await host.start();
    const change = host.change();
    change.install(
      definePlugin({
        name: "first",
        provides: { value },
        setup({ events }) {
          events.on(ping, received);
          return { value: 1 };
        },
      }),
      { id: "first" },
    );
    change.install(
      definePlugin({
        name: "later",
        requires: { value },
        async setup() {
          entered.resolve();
          await gate.promise;
        },
      }),
      { id: "later" },
    );
    const applying = host.apply(await host.plan(change));
    await entered.promise;
    await host.use(sender, (service) => service.send());
    expect(received).not.toHaveBeenCalled();
    gate.reject(new Error("later failed"));
    await expect(applying).rejects.toMatchObject({ details: { outcome: "restored" } });
    await host.use(sender, (service) => service.send());
    expect(received).not.toHaveBeenCalled();
    expect(host.installation("first")).toBeUndefined();
    await host.stop();
  });

  it("rejects preparation-time event emission", async () => {
    const ping = event<void>("host/preparing");
    const host = createHost({
      resourceAuthority,
      installations: [
        {
          id: "a",
          plugin: definePlugin({ name: "a", setup: ({ events }) => events.emit(ping, undefined) }),
        },
      ],
    });
    await expect(host.start()).rejects.toMatchObject({ details: { outcome: "restored" } });
    expect(host.status).toBe("stopped");
  });

  it("returns Busy without changing or consuming an approved plan", async () => {
    const host = createHost({
      resourceAuthority,
      installations: [{ id: "a", plugin: provider(1) }],
    });
    await host.start();
    const entered = Promise.withResolvers<void>(),
      exit = Promise.withResolvers<void>();
    const using = host.use(value, async () => {
      entered.resolve();
      await exit.promise;
    });
    await entered.promise;
    const change = host.change();
    change.update(host.installation("a")!, { plugin: provider(2) });
    const plan = await host.plan(change),
      revision = host.stateRevision;
    await expect(host.apply(plan)).rejects.toMatchObject({
      code: "HOST_BUSY",
      details: { outcome: "rejected" },
    });
    await expect(host.stop()).rejects.toMatchObject({ code: "HOST_BUSY" });
    expect(host.stateRevision).toBe(revision);
    exit.resolve();
    await using;
    await host.apply(plan);
    expect((await read(host, value)).value).toBe(2);
    await host.stop();
  });

  it("does not deadlock a callback that requests its own shutdown", async () => {
    const host = createHost({
      resourceAuthority,
      installations: [{ id: "a", plugin: provider(1) }],
    });
    await host.start();
    await host.use(value, async () => {
      await expect(host.stop()).rejects.toMatchObject({ code: "HOST_BUSY" });
    });
    await host.stop();
  });

  it("keeps failed cleanup quarantined and cannot duplicate unfreed resources", async () => {
    let owned = 0;
    const cleanup = vi.fn<() => never>(() => {
      throw new Error("release failed");
    });
    const plugin = definePlugin({
      name: "leaking",
      provides: { value },
      setup({ lifetime }) {
        owned++;
        lifetime.defer(cleanup);
        return { value: owned };
      },
    });
    const host = createHost({ resourceAuthority, installations: [{ id: "a", plugin }] });
    await host.start();
    await expect(replace(host, "a", provider(2))).rejects.toMatchObject({
      code: "HOST_QUARANTINED",
    });
    expect(host.status).toBe("quarantined");
    expect(host.diagnostics.get().unresolved).toHaveLength(1);
    await expect(host.start()).rejects.toMatchObject({ code: "HOST_QUARANTINED" });
    await expect(host.stop()).rejects.toMatchObject({ code: "HOST_QUARANTINED" });
    expect(() => host.change()).toThrowError(expect.objectContaining({ code: "HOST_QUARANTINED" }));
    expect(owned).toBe(1);
    expect(cleanup).toHaveBeenCalledOnce();
  });

  it("restores old declarations and source on activation failure", async () => {
    const host = createHost({
      resourceAuthority,
      installations: [{ id: "a", plugin: provider(1), origin: { version: "1" } }],
    });
    await host.start();
    const handle = host.installation("a")!;
    const broken = definePlugin({
      name: "broken",
      provides: { value },
      setup() {
        throw new Error("new failed");
      },
    });
    await expect(replace(host, "a", broken)).rejects.toMatchObject({
      details: { outcome: "restored" },
    });
    expect(host.installation("a")).toBe(handle);
    expect(handle.origin).toEqual({ version: "1" });
    expect((await read(host, value)).value).toBe(1);
    expect(host.diagnostics.get().error?.message).toContain("new failed");
    await replace(host, "a", provider(3));
    expect(handle.origin).toBeUndefined();
    expect((await read(host, value)).value).toBe(3);
    await host.stop();
  });

  it("quarantines when restoration cannot reestablish the old graph", async () => {
    let starts = 0;
    const old = definePlugin({
      name: "old",
      setup() {
        if (++starts > 1) throw new Error("restore failed");
      },
    });
    const host = createHost({ resourceAuthority, installations: [{ id: "a", plugin: old }] });
    await host.start();
    await expect(
      replace(
        host,
        "a",
        definePlugin({
          name: "new",
          setup() {
            throw new Error("new failed");
          },
        }),
      ),
    ).rejects.toMatchObject({ details: { outcome: "quarantined", phase: "restore" } });
    expect(host.status).toBe("quarantined");
  });

  it("quarantines startup cleanup failures", async () => {
    const host = createHost({
      resourceAuthority,
      installations: [
        {
          id: "a",
          plugin: definePlugin({
            name: "a",
            setup({ lifetime }) {
              lifetime.defer(() => {
                throw new Error("cleanup");
              });
              throw new Error("setup");
            },
          }),
        },
      ],
    });
    await expect(host.start()).rejects.toMatchObject({ details: { outcome: "quarantined" } });
    expect(host.diagnostics.get().unresolved[0]?.lifetime.unresolved.length).toBeGreaterThan(0);
  });

  it("keeps contributions dynamic without rebuilding their consumer", async () => {
    const items = extensionPoint<number>("host/items"),
      starts = vi.fn<() => void>();
    const consumer = definePlugin({
      name: "consumer",
      requires: { items },
      setup() {
        starts();
      },
    });
    const host = createHost({
      resourceAuthority,
      installations: [{ id: "consumer", plugin: consumer }],
    });
    const view = host.contributions(items);
    await host.start();
    const change = host.change();
    const installed = change.install(
      definePlugin({
        name: "item",
        setup({ contributions }) {
          contributions.add(items, "one", 1);
        },
      }),
      { id: "item" },
    );
    await host.apply(await host.plan(change));
    expect(
      (await Promise.all(view.get().map((id) => view.use(id, (value) => value)))).map(
        ({ value }) => value,
      ),
    ).toEqual([1]);
    expect(starts).toHaveBeenCalledOnce();
    const remove = host.change();
    remove.remove(installed);
    await host.apply(await host.plan(remove));
    expect(view.get().length).toBe(0);
    await host.stop();
  });

  it("keeps observer failures outside the committed outcome", async () => {
    const report = vi.fn<(error: unknown) => void>();
    const host = createHost({
      resourceAuthority,
      onError: report,
      installations: [{ id: "a", plugin: provider(1) }],
    });
    const subscription = host.diagnostics.subscribe(() => {
      throw new Error("observer");
    });
    await expect(host.start()).resolves.toEqual({ stateRevision: 1, affectedInstallations: ["a"] });
    expect((await read(host, value)).value).toBe(1);
    expect(report).toHaveBeenCalled();
    subscription[Symbol.dispose]();
    await host.stop();
  });

  it("observes failing asynchronous error reporters through the terminal logger", async () => {
    const log = vi.fn<(record: HostLogRecord) => void>();
    const host = createHost({
      resourceAuthority,
      log,
      onError: async () => {
        throw new Error("report");
      },
    });
    host.diagnostics.subscribe(() => {
      throw new Error("observer");
    });
    await host.start();
    await vi.waitFor(() =>
      expect(log).toHaveBeenCalledWith({
        level: "error",
        message: expect.any(AggregateError),
        details: [],
      }),
    );
    await host.stop();
  });

  it("adds immutable instance identity to log records and revokes a retained logger", async () => {
    const log = vi.fn<(record: HostLogRecord) => void>();
    let retainedContext!: PluginContext<{}>;
    const host = createHost({
      resourceAuthority,
      name: "demo",
      log,
      installations: [
        {
          id: "a",
          plugin: definePlugin({
            name: "a",
            setup(context) {
              retainedContext = context;
              for (const level of ["debug", "info", "warn", "error"] as const)
                context.logger[level]("ready", { pluginName: "business detail" });
              context.lifetime.defer(() => context.logger.info("closing"));
            },
          }),
        },
      ],
    });
    await host.start();
    expect(log).toHaveBeenCalledWith({
      level: "info",
      message: "ready",
      details: [{ pluginName: "business detail" }],
      instance: {
        hostName: "demo",
        installationId: "a",
        pluginName: "a",
        generation: 1,
        groupId: undefined,
      },
    });
    expect(Object.isFrozen(retainedContext.metadata)).toBe(true);
    await host.stop();
    expect(() => retainedContext.logger.info("late")).toThrowError(
      expect.objectContaining({ code: "LIFETIME_DISPOSED" }),
    );
  });

  it("lends detached event and contribution operations without claiming Core scopes as resources", async () => {
    const claim = vi.fn<(resource: Resource) => () => void>((resource) =>
      resourceAuthority.claim(resource),
    );
    const notice = event<string>("host/detached-notice");
    const items = extensionPoint<number>("host/detached-items");
    const heard: string[] = [];
    let detachedEmit!: EventOperations["emit"];
    const host = createHost({
      resourceAuthority: {
        claim,
        markControlHandle: (handle) => resourceAuthority.markControlHandle(handle),
      },
      installations: [
        {
          id: "detached",
          plugin: definePlugin({
            name: "detached",
            setup({ events, contributions }) {
              const { on, emit } = events;
              const { add } = contributions;
              on(notice, (payload) => {
                heard.push(payload);
              });
              add(items, "first", 1);
              detachedEmit = emit;
            },
          }),
        },
      ],
    });
    await host.start();
    await detachedEmit(notice, "published");
    expect(heard).toEqual(["published"]);
    expect(host.contributions(items).get()).toEqual(["detached/first"]);
    expect(claim).not.toHaveBeenCalled();
    await host.stop();
  });

  it.each([
    { name: " " },
    { name: " padded " },
    { log: {} },
    { onError: 1 },
    { shutdownTimeoutMilliseconds: 0 },
    { restorationTimeoutMilliseconds: 0 },
    { restorationTimeoutMilliseconds: null },
    { restorationTimeoutMilliseconds: Number.NaN },
    { restorationTimeoutMilliseconds: Number.POSITIVE_INFINITY },
    { restorationTimeoutMilliseconds: 2 ** 31 },
    { restorationTimeoutMilliseconds: "1000" },
    { groups: {} },
    { installations: {} },
  ])("validates Host input %j", (options) => {
    expect(() => createHost({ resourceAuthority, ...options } as never)).toThrow(TypeError);
  });

  it.each([undefined, {}, null, { extra: 1 }, { value: 1, extra: 1 }])(
    "rejects malformed setup output %j",
    async (result) => {
      const host = createHost({
        resourceAuthority,
        installations: [
          {
            id: "a",
            plugin: definePlugin({ name: "a", provides: { value }, setup: () => result as never }),
          },
        ],
      });
      await expect(host.start()).rejects.toMatchObject({
        details: { outcome: "restored" },
        cause: { code: "PROVIDES_INVALID", details: { installation: "a" } },
      });
    },
  );

  it("rejects a value from a declaration without provisions", async () => {
    const host = createHost({
      resourceAuthority,
      installations: [{ id: "a", plugin: definePlugin({ name: "a", setup: () => ({}) as never }) }],
    });
    await expect(host.start()).rejects.toMatchObject({
      details: { outcome: "restored" },
      cause: { code: "PROVIDES_INVALID", details: { installation: "a" } },
    });
  });

  it.each(["getPrototypeOf", "ownKeys", "getOwnPropertyDescriptor"] as const)(
    "preserves the cause of an unreadable fulfilled setup result at %s",
    async (operation) => {
      const failure = new Error("provided values became inaccessible");
      const output = new Proxy(
        { value: 1 },
        {
          [operation]: () => {
            throw failure;
          },
        },
      );
      const host = createHost({
        resourceAuthority,
        installations: [
          {
            id: "provider",
            plugin: definePlugin({
              name: "provider",
              provides: { value },
              setup: () => Promise.resolve(output),
            }),
          },
        ],
      });
      await expect(host.start()).rejects.toMatchObject({
        code: "TRANSITION_FAILED",
        details: { outcome: "restored" },
        cause: {
          code: "PROVIDES_INVALID",
          details: { installation: "provider" },
          cause: failure,
        },
      });
      expect(host.status).toBe("stopped");
    },
  );
});

it("reports the concrete Service cycle even in a dependency graph deeper than the call stack", () => {
  const count = 8_000;
  const tokens = Array.from({ length: count }, (_, index) => service<void>(`chain/${index}`));
  const installations = tokens.map((token, index) => ({
    id: String(index),
    plugin: definePlugin({
      name: String(index),
      provides: { token },
      requires: { previous: tokens[(index + count - 1) % count]! },
      setup: () => ({ token: undefined }),
    }),
  }));
  let reason: unknown;
  try {
    createHost({ resourceAuthority, installations });
  } catch (error) {
    reason = error;
  }
  expect(reason).toMatchObject({ code: "SERVICE_CYCLE" });
  const path = (reason as { details: { dependencyPath: readonly string[] } }).details
    .dependencyPath;
  expect(path).toHaveLength(count + 1);
  expect(path[0]).toBe(path[count]);
  expect(Number(path[1])).toBe((Number(path[0]) + 1) % count);
});
