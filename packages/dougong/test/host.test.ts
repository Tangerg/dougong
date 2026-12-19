import { captureUnhandledErrors } from "../../../shared/test-support/unhandled-errors";
import { afterMilliseconds } from "../../../shared/test-support/deadline";
import { describe, expect, it, vi } from "vitest";
import { installPlugin, stagePlugin } from "../../../shared/test-support/plugins";
import {
  type AnyPlugin,
  createHost,
  definePlugin,
  type Host,
  type HostLogRecord,
  type PluginContext,
} from "../src/index";
import { event, extensionPoint, optional, service, type Service } from "dougong/contracts";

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
  change.replace(host.installation(id)!, { plugin });
  return host.apply(await host.plan(change));
}
async function read<T>(host: Host, token: Service<T>) {
  return host.use(token, (item) => item);
}

describe("Host execution", () => {
  it("borrows synchronously through nested calls and returns every hold before returning or throwing", async () => {
    await using host = createHost();
    const change = host.change();
    change.install("source", { plugin: provider(4) });
    await host.apply(await host.plan(change));
    const unavailable = expect.objectContaining({ code: "SERVICE_UNAVAILABLE" });
    expect(() => host.useSync(optional(value), () => 1)).toThrow(unavailable);
    await host.start();
    const foreground = () => host.diagnostics.get().installations[0]!.lifetime!.foreground;
    const { useSync } = host;
    expect(
      useSync(value, (first) => {
        expect(foreground()).toBe(1);
        const second = useSync(optional(value), (current) => {
          expect(foreground()).toBe(2);
          return current!;
        });
        expect(foreground()).toBe(1);
        return first + second;
      }),
    ).toBe(8);
    expect(foreground()).toBe(0);
    const failure = new Error("read failed");
    expect(() =>
      useSync(value, () => {
        throw failure;
      }),
    ).toThrow(failure);
    expect(foreground()).toBe(0);
    expect(() => useSync(output, () => 1)).toThrow(unavailable);
    expect(useSync(optional(output), (missing) => missing)).toBeUndefined();
    expect(() => useSync(optional(output), (() => Promise.resolve()) as never)).toThrow(TypeError);
    expect(() => useSync(value, null as never)).toThrow("callback");
  });

  it("reports late rejection after a synchronous borrow has already thrown", async () => {
    const errors: unknown[] = [];
    await using host = createHost({
      onError: (error) => {
        errors.push(error);
      },
    });
    const initial = host.change();
    initial.install("source", { plugin: provider(1) });
    await host.apply(await host.plan(initial));
    await host.start();
    const failure = new Error("operation failed");
    const missing = new Error("optional operation failed");
    const completion = Promise.withResolvers<never>();
    expect(() => host.useSync(value, (() => completion.promise) as never)).toThrow(TypeError);
    expect(() => host.useSync(optional(output), (() => Promise.reject(missing)) as never)).toThrow(
      TypeError,
    );
    completion.reject(failure);
    await expect(completion.promise).rejects.toBe(failure);
    expect(errors).toEqual([missing, failure]);
    expect(host.diagnostics.get().installations[0]!.lifetime!.foreground).toBe(0);
  });

  it("rejects an asynchronous sync callback immediately but protects its provider until settlement", async () => {
    await using host = createHost();
    const initial = host.change();
    initial.install("source", { plugin: provider(1) });
    await host.apply(await host.plan(initial));
    await host.start();
    const change = host.change();
    change.replace(host.installation("source")!, { plugin: provider(2) });
    const plan = await host.plan(change);
    const completion = Promise.withResolvers<void>();
    try {
      expect(() => host.useSync(value, (() => completion.promise) as never)).toThrow(TypeError);
      await expect(host.apply(plan)).rejects.toMatchObject({ code: "HOST_BUSY" });
    } finally {
      completion.resolve();
      await completion.promise;
    }
    await host.apply(plan);
    expect(host.useSync(value, (current) => current)).toBe(2);
  });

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
    const host = createHost();
    const initial = host.change();
    initial.install("b", { plugin: outputProvider });
    initial.install("a", { plugin: valueProvider });
    await host.apply(await host.plan(initial));
    expect(steps).toEqual([]);
    expect(host.status).toBe("stopped");
    await expect(read(host, output)).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    await host.start();
    expect(await read(host, output)).toBe(8);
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
    await using host = createHost();
    const initial = host.change();
    initial.install("a", { plugin: make("a") });
    initial.install("b", { plugin: make("b") });
    await host.apply(await host.plan(initial));
    const starting = host.start();
    await vi.waitFor(() => expect(entered).toBe(2));
    gate.resolve();
    await starting;
  });

  it("cancels sibling preparation with the failure and joins it", async () => {
    const entered = Promise.withResolvers<void>();
    const failure = new Error("broken");
    const completed = vi.fn<(reason: unknown) => void>();
    const host = createHost();
    const initial = host.change();
    stagePlugin(initial, {
      name: "waiter",
      async setup({ lifetime }) {
        entered.resolve();
        await new Promise<void>((resolve) => lifetime.signal.onAbort(() => resolve()));
        completed(lifetime.signal.reason);
      },
    });
    stagePlugin(initial, {
      name: "failure",
      async setup() {
        await entered.promise;
        throw failure;
      },
    });
    await host.apply(await host.plan(initial));
    await expect(host.start()).rejects.toMatchObject({ details: { outcome: "restored" } });
    expect(completed).toHaveBeenCalledExactlyOnceWith(failure);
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
    await using host = createHost();
    const initial = host.change();
    initial.install("provider", { plugin: provider(3) });
    initial.install("consumer", { plugin: consumer });
    await host.apply(await host.plan(initial));
    await host.start();
    expect(await read(host, output)).toBe(3);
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
    await using host = createHost();
    const initial = host.change();
    initial.install("provider", { plugin: provider(1, () => count.provider++) });
    initial.install("consumer", { plugin: consumer });
    initial.install("other", { plugin: other });
    await host.apply(await host.plan(initial));
    await host.start();
    const change = host.change();
    change.replace(host.installation("provider")!, { plugin: provider(2, () => count.provider++) });
    const plan = await host.plan(change);
    expect(plan.report.impact.map(({ installation }) => installation)).toEqual([
      "provider",
      "consumer",
    ]);
    expect(plan.report.impact).toContainEqual({
      installation: "consumer",
      kind: "providerChanged",
      services: [{ contract: value.id, provider: "provider", previousProvider: "provider" }],
    });
    expect(plan.report.bindings.before).toBe(host.diagnostics.get().bindings);
    expect(host.diagnostics.get().bindings).toEqual([
      { installation: "consumer", contract: value.id, optional: false, provider: "provider" },
    ]);
    await host.apply(plan);
    expect(plan.report.bindings.after).toBe(host.diagnostics.get().bindings);
    expect(count).toEqual({ provider: 2, consumer: 2, other: 1 });
    expect(await read(host, output)).toBe(3);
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
    await using host = createHost();
    const initial = host.change();
    initial.install("consumer", { plugin: consumer });
    await host.apply(await host.plan(initial));
    await host.start();
    expect(await read(host, output)).toBe(0);
    const add = host.change();
    const installed = add.install("provider", { plugin: provider(5) });
    await host.apply(await host.plan(add));
    expect(await read(host, output)).toBe(5);
    const remove = host.change();
    remove.remove(installed);
    await host.apply(await host.plan(remove));
    expect(await read(host, output)).toBe(0);
    expect(await host.use(optional(value), (result) => result)).toBeUndefined();
    expect(installed.status).toBe("removed");
  });

  it("rejects conflicts, missing providers and cycles before setup", async () => {
    const setup = vi.fn<() => void>();
    const missing = definePlugin({ name: "missing", requires: { value }, setup });
    const host = createHost();
    const unsatisfied = host.change();
    unsatisfied.install("missing", { plugin: missing });
    await expect(host.plan(unsatisfied)).rejects.toMatchObject({ code: "SERVICE_MISSING" });
    const competing = host.change();
    competing.install("a", { plugin: provider(1) });
    competing.install("b", { plugin: provider(2) });
    await expect(host.plan(competing)).rejects.toMatchObject({ code: "SERVICE_CONFLICT" });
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
    const cycle = host.change();
    cycle.install("a", { plugin: valueProvider });
    cycle.install("b", { plugin: outputProvider });
    await expect(host.plan(cycle)).rejects.toMatchObject({ code: "SERVICE_CYCLE" });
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
    await using host = createHost();
    const initial = host.change();
    initial.install("emitter", { plugin: emitter });
    await host.apply(await host.plan(initial));
    await host.start();
    const change = host.change();
    stagePlugin(change, {
      name: "first",
      provides: { value },
      setup({ events }) {
        events.on(ping, received);
        return { value: 1 };
      },
    });
    stagePlugin(change, {
      name: "later",
      requires: { value },
      async setup() {
        entered.resolve();
        await gate.promise;
      },
    });
    const applying = host.apply(await host.plan(change));
    await entered.promise;
    await host.use(sender, (service) => service.send());
    expect(received).not.toHaveBeenCalled();
    gate.reject(new Error("later failed"));
    await expect(applying).rejects.toMatchObject({ details: { outcome: "restored" } });
    await host.use(sender, (service) => service.send());
    expect(received).not.toHaveBeenCalled();
    expect(host.installation("first")).toBeUndefined();
  });

  it("rejects preparation-time event emission", async () => {
    const ping = event<void>("host/preparing");
    const host = createHost();
    await installPlugin(host, { name: "a", setup: ({ events }) => events.emit(ping, undefined) });
    await expect(host.start()).rejects.toMatchObject({ details: { outcome: "restored" } });
    expect(host.status).toBe("stopped");
  });

  it("returns Busy without changing or consuming an approved plan", async () => {
    await using host = createHost();
    const initial = host.change();
    initial.install("a", { plugin: provider(1) });
    await host.apply(await host.plan(initial));
    await host.start();
    const entered = Promise.withResolvers<void>(),
      exit = Promise.withResolvers<void>();
    const using = host.use(value, async () => {
      entered.resolve();
      await exit.promise;
    });
    await entered.promise;
    const change = host.change();
    change.replace(host.installation("a")!, { plugin: provider(2) });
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
    expect(await read(host, value)).toBe(2);
  });

  it("does not deadlock a callback that requests its own shutdown", async () => {
    await using host = createHost();
    const initial = host.change();
    initial.install("a", { plugin: provider(1) });
    await host.apply(await host.plan(initial));
    await host.start();
    await host.use(value, async () => {
      await expect(host.stop()).rejects.toMatchObject({ code: "HOST_BUSY" });
    });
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
    const host = createHost();
    const initial = host.change();
    initial.install("a", { plugin });
    await host.apply(await host.plan(initial));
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
    await using host = createHost();
    const initial = host.change();
    initial.install("a", { plugin: provider(1), origin: { version: "1" } });
    await host.apply(await host.plan(initial));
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
    expect(await read(host, value)).toBe(1);
    expect(host.diagnostics.get().error?.message).toContain("new failed");
    await replace(host, "a", provider(3));
    expect(handle.origin).toBeUndefined();
    expect(await read(host, value)).toBe(3);
  });

  it("quarantines when restoration cannot reestablish the old graph", async () => {
    let starts = 0;
    const old = definePlugin({
      name: "old",
      setup() {
        if (++starts > 1) throw new Error("restore failed");
      },
    });
    const host = createHost();
    const initial = host.change();
    initial.install("a", { plugin: old });
    await host.apply(await host.plan(initial));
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
    await using host = createHost();
    const initial = host.change();
    initial.install("consumer", { plugin: consumer });
    await host.apply(await host.plan(initial));
    const view = host.contributions(items);
    await host.start();
    const change = host.change();
    const installed = change.install("item", {
      plugin: definePlugin({
        name: "item",
        setup({ contributions }) {
          contributions.add(items, "one", 1);
        },
      }),
    });
    await host.apply(await host.plan(change));
    expect(await Promise.all(view.get().map((id) => view.use(id, (value) => value)))).toEqual([1]);
    expect(starts).toHaveBeenCalledOnce();
    const remove = host.change();
    remove.remove(installed);
    await host.apply(await host.plan(remove));
    expect(view.get().length).toBe(0);
  });

  it("keeps observer failures outside the committed outcome", async () => {
    const report = vi.fn<(error: unknown) => void>();
    await using host = createHost({ onError: report });
    const initial = host.change();
    initial.install("a", { plugin: provider(1) });
    await host.apply(await host.plan(initial));
    const subscription = host.diagnostics.subscribe(() => {
      throw new Error("observer");
    });
    await expect(host.start()).resolves.toEqual({ stateRevision: 2, affectedInstallations: ["a"] });
    expect(await read(host, value)).toBe(1);
    expect(report).toHaveBeenCalled();
    subscription[Symbol.dispose]();
  });

  it("surfaces unhandled background failures without a console or a logger", async () => {
    using unhandled = captureUnhandledErrors();
    await using host = createHost();
    const failure = new Error("background");
    host.reportError(failure);
    expect(unhandled).toHaveBeenCalledExactlyOnceWith(failure);
  });

  it("observes failing asynchronous error reporters through the terminal logger", async () => {
    const log = vi.fn<(record: HostLogRecord) => void>();
    await using host = createHost({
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
  });

  it.each(["throw", "reject"] as const)(
    "calls a failing terminal logger once (%s)",
    async (outcome) => {
      using unhandled = captureUnhandledErrors();
      const observed = new Error("observer");
      const failure = new Error("logger failed");
      const log = vi.fn<(record: HostLogRecord) => void>(() => {
        if (outcome === "throw") throw failure;
        return Promise.reject(failure);
      });
      const host = createHost({ log });
      const subscription = host.diagnostics.subscribe(() => {
        subscription[Symbol.dispose]();
        throw observed;
      });

      try {
        await expect(host.start()).resolves.toMatchObject({ stateRevision: 1 });
        expect(log).toHaveBeenCalledExactlyOnceWith({
          level: "error",
          message: observed,
          details: [],
        });
        expect(unhandled).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            errors: [
              observed,
              outcome === "throw" ? failure : new TypeError("Logger methods must be synchronous"),
            ],
          }),
        );
      } finally {
        subscription[Symbol.dispose]();
        await host.stop();
      }
    },
  );

  it("revokes detached logging when a failed child prevents parent cleanup", async () => {
    const log = vi.fn<(record: HostLogRecord) => void>();
    const onError = vi.fn<(error: unknown) => void>();
    const host = createHost({ log, onError });
    const release = vi.fn<() => void>();
    let write!: PluginContext<{}>["logger"]["info"];
    await installPlugin(host, {
      name: "parent",
      setup({ lifetime, logger }) {
        write = logger.info;
        lifetime.defer(release);
        lifetime.child("child").defer(() => {
          throw new Error("failed child release");
        });
      },
    });
    await host.start();
    using _subscription = host.diagnostics.subscribe(() => {
      if (host.diagnostics.get().installations[0]?.lifetime?.phase === "quarantined")
        write("during failure notification");
    });
    await expect(host.stop()).rejects.toMatchObject({ code: "HOST_QUARANTINED" });
    expect(release).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ code: "LIFETIME_DISPOSED" }));
    expect(() => write("late")).toThrowError(
      expect.objectContaining({ code: "LIFETIME_DISPOSED" }),
    );
    expect(log).not.toHaveBeenCalled();
  });

  it("adds immutable instance identity to log records and revokes a retained logger", async () => {
    const log = vi.fn<(record: HostLogRecord) => void>();
    const onError = vi.fn<(error: unknown) => void>();
    let retainedContext!: PluginContext<{}>;
    const host = createHost({ name: "demo", log, onError });
    await installPlugin(host, {
      name: "a",
      setup(context) {
        retainedContext = context;
        for (const level of ["debug", "info", "warn", "error"] as const) {
          const write = context.logger[level];
          write("ready", { pluginName: "business detail" });
        }
        context.lifetime.defer(() => context.logger.info("closing"));
      },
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
    expect(Symbol.dispose in retainedContext.logger).toBe(false);
    using _subscription = host.diagnostics.subscribe(() => {
      if (host.diagnostics.get().installations[0]?.lifetime?.phase === "disposed")
        retainedContext.logger.info("during disposal notification");
    });
    await host.stop();
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ code: "LIFETIME_DISPOSED" }));
    expect(log).toHaveBeenLastCalledWith(expect.objectContaining({ message: "closing" }));
    expect(() => retainedContext.logger.info("late")).toThrowError(
      expect.objectContaining({ code: "LIFETIME_DISPOSED" }),
    );
  });

  it.each([
    { name: null },
    { name: " " },
    { name: " padded " },
    { log: {} },
    { onError: 1 },
    { shutdownDeadline: 0 },
    { restorationDeadline: 0 },
    { restorationDeadline: null },
    { restorationDeadline: Number.NaN },
    { restorationDeadline: Number.POSITIVE_INFINITY },
    { restorationDeadline: 2 ** 31 },
    { restorationDeadline: "1000" },
    { groups: [] },
    { installations: [] },
  ])("validates Host input %j", (options) => {
    expect(() => createHost({ ...options } as never)).toThrow(TypeError);
  });

  it.each([undefined, {}, null, { extra: 1 }, { value: 1, extra: 1 }])(
    "rejects malformed setup output %j",
    async (result) => {
      const host = createHost();
      const initial = host.change();
      initial.install("a", {
        plugin: definePlugin({ name: "a", provides: { value }, setup: () => result as never }),
      });
      await host.apply(await host.plan(initial));
      await expect(host.start()).rejects.toMatchObject({
        details: { outcome: "restored" },
        cause: { code: "PROVIDES_INVALID", details: { installation: "a" } },
      });
    },
  );

  it("rejects a value from a declaration without provisions", async () => {
    const host = createHost();
    const initial = host.change();
    initial.install("a", { plugin: definePlugin({ name: "a", setup: () => ({}) as never }) });
    await host.apply(await host.plan(initial));
    await expect(host.start()).rejects.toMatchObject({
      details: { outcome: "restored" },
      cause: { code: "PROVIDES_INVALID", details: { installation: "a" } },
    });
  });

  it("preserves the cause of an unreadable fulfilled setup result", async () => {
    const failure = new Error("provided values became inaccessible");
    const output = new Proxy(
      { value: 1 },
      {
        ownKeys: () => {
          throw failure;
        },
      },
    );
    const host = createHost();
    await installPlugin(host, {
      name: "provider",
      provides: { value },
      setup: () => Promise.resolve(output),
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
  });
});

it("excludes an acyclic consumer and its other provider from a cycle witness", async () => {
  const left = service<number>("cycle/left");
  const right = service<number>("cycle/right");
  const ready = service<number>("cycle/ready");
  const host = createHost();
  const change = host.change();
  stagePlugin(change, { name: "reader", requires: { ready, left }, setup() {} });
  stagePlugin(change, { name: "ready", provides: { ready }, setup: () => ({ ready: 1 }) });
  stagePlugin(change, {
    name: "left",
    requires: { right },
    provides: { left },
    setup: () => ({ left: 1 }),
  });
  stagePlugin(change, {
    name: "right",
    requires: { left },
    provides: { right },
    setup: () => ({ right: 1 }),
  });
  await expect(host.plan(change)).rejects.toMatchObject({
    code: "SERVICE_CYCLE",
    details: { dependencyPath: ["left", "right", "left"] },
  });
  expect(host.diagnostics.get().installations).toEqual([]);
});

it("reports the concrete Service cycle even in a dependency graph deeper than the call stack", async () => {
  const count = 8_000;
  const tokens = Array.from({ length: count }, (_, index) => service<void>(`chain/${index}`));
  const host = createHost();
  const change = host.change();
  for (const [index, token] of tokens.entries())
    change.install(String(index), {
      plugin: definePlugin({
        name: String(index),
        provides: { token },
        requires: { previous: tokens[(index + count - 1) % count]! },
        setup: () => ({ token: undefined }),
      }),
    });
  let reason: unknown;
  try {
    await host.plan(change);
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

it("gives application callbacks only their explicit context", async () => {
  const receivers: unknown[] = [];
  const report = function (this: unknown) {
    receivers.push(this);
  };
  await using host = createHost({ onError: report, log: report });
  const initial = host.change();
  initial.install("owner", {
    plugin: definePlugin({
      name: "owner",
      setup: function (this: unknown, { logger }) {
        receivers.push(this);
        logger.info("ready");
      },
    }),
  });
  await host.apply(await host.plan(initial));
  using _subscription = host.diagnostics.subscribe(() => {
    throw new Error("subscriber failed");
  });
  await host.start();
  expect(receivers.length).toBeGreaterThan(1);
  expect(receivers.every((receiver) => receiver === undefined)).toBe(true);
});

it("keeps the admitted log sink for both the original plugin and Host errors", async () => {
  const calls: string[] = [];
  const options = {
    log: ({ level }: { level: string }) => {
      calls.push(level);
    },
  };
  const host = createHost({ ...options });
  await installPlugin(host, {
    name: "logging",
    setup({ logger, lifetime }) {
      logger.info("message");
      lifetime.spawn(() => {
        throw new Error("task");
      });
    },
  });
  options.log = () => {
    calls.push("replacement");
  };
  await host.start();
  await host.stop();
  expect(calls).toEqual(["info", "error"]);
});

it("keeps installation identity and status under the Host's control", async () => {
  await using host = createHost();
  await installPlugin(host, { name: "installed", setup() {} });
  const installation = host.installation("installed")!;
  expect(Reflect.set(installation, "id", "other")).toBe(false);
  expect(Reflect.defineProperty(installation, "status", { value: "running" })).toBe(false);
  expect(installation.status).toBe("stopped");
  await host.start();
  expect(host.installation("installed")).toBe(installation);
  expect(installation.status).toBe("running");
});

it("keeps timer limits in the application scheduler and rejects numeric deadline options", () => {
  const limit = 2 ** 31 - 1;
  expect(() => afterMilliseconds(limit + 1)).toThrow(RangeError);
  expect(createHost({ shutdownDeadline: afterMilliseconds(limit) }).status).toBe("stopped");
  expect(() => createHost({ shutdownTimeoutMilliseconds: 1 } as never)).toThrow(TypeError);
  expect(() => createHost({ restorationTimeoutMilliseconds: 1 } as never)).toThrow(TypeError);
});
