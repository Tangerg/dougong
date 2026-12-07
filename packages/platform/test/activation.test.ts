import { type AnyPlugin, createHost, definePlugin, optional, service } from "dougong";
import { describe, expect, it, vi } from "vitest";
import { ActivationPlan } from "../src/activation/plan";
import { RegistrationRecord } from "../src/activation/registration";
import { createPlatform, memoryLoader, type Platform } from "../src/index";
import { add, emptyPlugin, fixture, select, VALUE, valuePlugin } from "./fixtures";

describe("activation compilation", () => {
  it("previews metadata without authorizing, loading or running code", async () => {
    const load = vi.fn<() => void>();
    const authorize = vi.fn<() => void>();
    const host = createHost();
    await using platform = createPlatform({
      id: "preview",
      host,
      apiVersion: "1.0.0",
      load,
      authorize,
    });
    const registration = await select(platform, "sample", "one");
    const report = platform.preview([registration]);
    expect(report.selections).toEqual([
      expect.objectContaining({
        registrationId: registration.id,
        selectionRevision: 1,
        action: "install",
      }),
    ]);
    expect(report.blockers).toEqual([]);
    expect(load).not.toHaveBeenCalled();
    expect(authorize).not.toHaveBeenCalled();
    expect(host.installation(registration.id)).toBeUndefined();
  });

  it("loads a dependency closure and commits all installations once", async () => {
    const COUNTER = service<{ value: number }>("platform-test/dependency");
    const order: string[] = [];
    const dependencyPlugin = definePlugin({
      name: "dependency",
      provides: { counter: COUNTER },
      setup() {
        order.push("setup:dependency");
        return { counter: { value: 4 } };
      },
    });
    const root = definePlugin({
      name: "root",
      requires: { counter: COUNTER },
      provides: { value: VALUE },
      setup({ dependencies }) {
        order.push("setup:root");
        return { value: { value: dependencies.counter.value + 1 } };
      },
    });
    const modules = new Map<string, AnyPlugin>([
      ["dependency", dependencyPlugin],
      ["root", root],
    ]);
    await using host = createHost();
    await using platform = createPlatform({
      id: "closure",
      host,
      apiVersion: "1.0.0",
      load(reference: string) {
        order.push("load:" + reference);
        return modules.get(reference);
      },
    });
    const dependency = await select(platform, "dependency", "dependency");
    const registration = await select(platform, "root", "root", {
      dependencies: { dependency: "^1" },
    });
    await host.start();
    const before = host.stateRevision;
    await platform.activate([registration]);
    expect(host.stateRevision).toBe(before + 1);
    expect(order).toEqual(["load:dependency", "load:root", "setup:dependency", "setup:root"]);
    expect(await host.use(VALUE, (value) => value.value)).toBe(5);
    expect(dependency.snapshot?.status).toBe("installed");
    expect(platform.preview([registration]).selections.map((item) => item.action)).toEqual([
      "reuse",
      "reuse",
    ]);
    await platform.activate([registration]);
    expect(host.stateRevision).toBe(before + 1);
  });

  it("rolls back newly installed dependencies and preserves previously committed ones when the root fails", async () => {
    const root = definePlugin({
      name: "root",
      setup() {
        throw new Error("root failed");
      },
    });
    const { host, platform } = fixture([
      ["dependency", emptyPlugin("dependency")],
      ["root", root],
    ]);
    const dependency = await select(platform, "dependency", "dependency");
    const registration = await select(platform, "root", "root", {
      dependencies: { dependency: "*" },
    });
    await host.start();
    await expect(platform.activate([registration])).rejects.toMatchObject({
      code: "TRANSITION_FAILED",
    });
    expect(host.installation(dependency.id)).toBeUndefined();
    expect(host.installation(registration.id)).toBeUndefined();
    expect(registration.snapshot?.status).toBe("failed");
    expect(registration.snapshot?.error).toBeDefined();

    await platform.activate([dependency]);
    const installation = dependency.installation;
    await expect(platform.activate([registration])).rejects.toMatchObject({
      code: "TRANSITION_FAILED",
    });
    expect(dependency.installation).toBe(installation);
    expect(dependency.snapshot?.status).toBe("installed");
    expect(dependency.snapshot?.error).toBeUndefined();
    expect(registration.snapshot?.status).toBe("failed");
    await platform[Symbol.asyncDispose]();
    await host.stop();
  });

  it("does not stop live code when loading a replacement fails", async () => {
    const { host, platform } = fixture([["one", valuePlugin("sample", 1)]]);
    const registration = await select(platform, "sample", "one");
    await host.start();
    await platform.activate([registration]);
    const installation = registration.installation;
    const next = add(platform, "sample", "missing", "2.0.0");
    await platform.select([next]);
    await expect(platform.activate([registration])).rejects.toMatchObject({
      code: "MODULE_LOAD_FAILED",
    });
    expect(registration.selectedArtifact).toBe(next);
    expect(registration.snapshot?.activeOrigin?.manifest.version).toBe("1.0.0");
    expect(registration.installation).toBe(installation);
    expect(await host.use(VALUE, (value) => value.value)).toBe(1);
    await platform[Symbol.asyncDispose]();
    await host.stop();
  });

  it("keeps a failed selected update while Core restores the previous implementation", async () => {
    const broken = definePlugin({
      name: "sample",
      provides: { value: VALUE },
      setup() {
        throw new Error("new setup failed");
      },
    });
    await using host = createHost();
    const admitted: string[] = [];
    let permitted = "1.0.0";
    await using platform = createPlatform({
      id: "restore",
      host,
      apiVersion: "1.0.0",
      load: memoryLoader([
        ["one", valuePlugin("sample", 1)],
        ["two", broken],
      ]),
      authorize({ operation, origin }) {
        if (operation !== "activate") return;
        admitted.push(origin.revision);
        if (origin.revision !== permitted) throw new Error("denied");
      },
    });
    const registration = await select(platform, "sample", "one");
    await host.start();
    await platform.activate([registration]);
    const installation = registration.installation;
    const next = add(platform, "sample", "two", "2.0.0");
    permitted = next.origin.revision;
    await platform.select([next]);
    await expect(platform.activate([registration])).rejects.toMatchObject({
      code: "TRANSITION_FAILED",
    });
    expect(admitted).toEqual(["1.0.0", "2.0.0"]);
    expect(registration.selectedArtifact.origin.manifest.version).toBe("2.0.0");
    expect(registration.snapshot?.activeOrigin?.manifest.version).toBe("1.0.0");
    expect(registration.installation).toBe(installation);
    expect(await host.use(VALUE, (value) => value.value)).toBe(1);
  });

  it("projects committed source data even before Platform's Host subscriber runs", async () => {
    await using host = createHost();
    let platform: Platform<string>;
    const observations: Array<{ committed: unknown; projected: unknown }> = [];
    host.diagnostics.subscribe(() => {
      const registration = platform?.diagnostics.get().registrations.sample;
      if (registration) {
        observations.push({
          committed: host.installation(registration.id)?.origin?.revision,
          projected: registration.activeOrigin?.revision,
        });
      }
    });
    platform = createPlatform({
      id: "observe",
      host,
      apiVersion: "1.0.0",
      load: memoryLoader([
        ["one", valuePlugin("sample", 1)],
        ["two", valuePlugin("sample", 2)],
      ]),
    });
    const registration = await select(platform, "sample", "one");
    await host.start();
    await platform.activate([registration]);
    await platform.select([add(platform, "sample", "two", "2.0.0")]);
    await platform.activate([registration]);
    expect(registration.snapshot?.activeOrigin?.manifest.version).toBe("2.0.0");
    expect(observations.some((item) => item.committed === "2.0.0")).toBe(true);
    expect(observations.every((item) => item.committed === item.projected)).toBe(true);
    expect(await host.use(VALUE, (value) => value.value)).toBe(2);
    await platform[Symbol.asyncDispose]();
  });

  it("validates the final manifest dependency graph for batch version upgrades", async () => {
    const modules = new Map([
      ["dependency-first", emptyPlugin("dependency")],
      ["dependency-second", emptyPlugin("dependency")],
      ["consumer1", emptyPlugin("consumer")],
      ["consumer2", emptyPlugin("consumer")],
    ]);
    const { host, platform } = fixture(modules);
    const dependency = await select(platform, "dependency", "dependency-first");
    const consumer = await select(platform, "consumer", "consumer1", {
      dependencies: { dependency: "^1" },
    });
    await host.start();
    await platform.activate([consumer]);
    await platform.select([add(platform, "dependency", "dependency-second", "2.0.0")]);
    expect(platform.preview([dependency]).blockers[0]?.code).toBe(
      "REGISTRATION_DEPENDENCY_INCOMPATIBLE",
    );
    await expect(platform.activate([dependency])).rejects.toMatchObject({
      code: "REGISTRATION_DEPENDENCY_INCOMPATIBLE",
    });
    await platform.select([
      add(platform, "consumer", "consumer2", "2.0.0", {
        manifest: { name: "consumer", version: "2.0.0", dependencies: { dependency: "^2" } },
      }),
    ]);
    const before = host.stateRevision;
    await platform.activate([consumer]);
    expect(host.stateRevision).toBe(before + 1);
    expect(dependency.snapshot?.activeOrigin?.manifest.version).toBe("2.0.0");
    expect(consumer.snapshot?.activeOrigin?.manifest.version).toBe("2.0.0");
    await platform[Symbol.asyncDispose]();
    await host.stop();
  });

  it("compiles removals and new providers into one valid Core plan", async () => {
    const { host, platform } = fixture([
      ["old", valuePlugin("old", 1)],
      ["new", valuePlugin("new", 2)],
    ]);
    const old = await select(platform, "old", "old");
    const next = await select(platform, "new", "new");
    await host.start();
    await platform.activate([old]);
    const before = host.stateRevision;
    const preview = platform.preview([next], { remove: [old] });
    expect(preview.removals).toEqual([{ registrationId: old.id, selectionRevision: 1 }]);
    await platform.activate([next], { remove: [old] });
    expect(host.stateRevision).toBe(before + 1);
    expect(old.snapshot).toBeUndefined();
    expect(await host.use(VALUE, (value) => value.value)).toBe(2);
    await platform[Symbol.asyncDispose]();
    await host.stop();
  });

  it("preflights contradictory closure removals before loading", async () => {
    const load = vi.fn<() => void>();
    await using platform = createPlatform({
      id: "contradiction",
      host: createHost(),
      apiVersion: "1.0.0",
      load,
    });
    const dependency = await select(platform, "dependency", "dependency");
    const consumer = await select(platform, "consumer", "consumer", {
      dependencies: { dependency: "*" },
    });
    await expect(platform.activate([consumer], { remove: [dependency] })).rejects.toMatchObject({
      code: "REGISTRATION_DEPENDENCY_MISSING",
      details: {
        outcome: "rejected",
        phase: "artifactPlanning",
        dependencyPath: ["consumer", "dependency"],
      },
    });
    expect(load).not.toHaveBeenCalled();
    expect(dependency.snapshot?.status).toBe("selected");
  });

  it("returns all structural blockers in a data-only preview", async () => {
    const { platform } = fixture();
    const registration = await select(platform, "root", "root", {
      dependencies: { absent: "*", other: "*" },
    });
    const report = platform.preview([registration]);
    expect(report.blockers.map((item) => item.dependencyPath)).toEqual([
      ["root", "absent"],
      ["root", "other"],
    ]);
    await expect(platform.activate([registration])).rejects.toBeInstanceOf(AggregateError);
    await platform[Symbol.asyncDispose]();
  });

  it("records a blocked closure on activation and clears it when its dependency becomes available", async () => {
    const { platform } = fixture(
      new Map(["root", "dependency"].map((name) => [name, emptyPlugin(name)])),
    );
    const root = await select(platform, "root", "root", { dependencies: { dependency: "*" } });
    expect(platform.preview([root]).blockers).toHaveLength(1);
    expect(root.snapshot?.error).toBeUndefined();
    await expect(platform.activate([root])).rejects.toMatchObject({
      code: "REGISTRATION_DEPENDENCY_MISSING",
    });
    expect(root.snapshot?.status).toBe("failed");
    expect(root.snapshot?.error?.details?.dependencyPath).toEqual(["root", "dependency"]);
    expect(platform.diagnostics.get().registrations.root?.error).toBe(root.snapshot?.error);
    await select(platform, "dependency", "dependency");
    await platform.activate([root]);
    expect(root.snapshot?.status).toBe("installed");
    expect(root.snapshot?.error).toBeUndefined();
    await platform[Symbol.asyncDispose]();
  });

  it("reports selected closure and unchanged consumer blockers together", async () => {
    const { platform } = fixture([
      ["dependency", emptyPlugin("dependency")],
      ["consumer", emptyPlugin("consumer")],
    ]);
    const dependency = await select(platform, "dependency", "dependency");
    const consumer = await select(platform, "consumer", "consumer", {
      dependencies: { dependency: "^1" },
    });
    await platform.activate([consumer]);
    await platform.select([add(platform, "dependency", "dependency", "2.0.0")]);
    const next = await select(platform, "next", "next", { dependencies: { absent: "*" } });
    const report = platform.preview([dependency, next]);
    expect(report.blockers.map((item) => item.code)).toEqual([
      "REGISTRATION_DEPENDENCY_INCOMPATIBLE",
      "REGISTRATION_DEPENDENCY_MISSING",
    ]);
    expect(platform.preview([next], { remove: [next] }).blockers).toEqual([
      expect.objectContaining({
        code: "REGISTRATION_DEPENDENCY_MISSING",
        dependencyPath: ["next"],
      }),
    ]);
    await platform[Symbol.asyncDispose]();
  });

  it("rejects cycles and incompatible selected dependencies before module evaluation", async () => {
    const { platform } = fixture();
    const one = await select(platform, "one", "one", { dependencies: { two: "^2" } });
    await select(platform, "two", "two", { dependencies: { one: "*" } });
    const codes = platform.preview([one]).blockers.map((item) => item.code);
    expect(codes).toContain("REGISTRATION_CYCLE");
    expect(codes).toContain("REGISTRATION_DEPENDENCY_INCOMPATIBLE");
    await platform[Symbol.asyncDispose]();
  });

  it("authorizes the activation again after its Loaders settle", async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const loaded: string[] = [];
    let allowed = true;
    const host = createHost();
    await using platform = createPlatform({
      id: "admission",
      host,
      apiVersion: "1.0.0",
      authorize({ origin }) {
        if (origin.manifest.name === "root" && !allowed) throw new Error("revoked");
      },
      async load(reference: string) {
        loaded.push(reference);
        if (reference === "dependency") {
          entered.resolve();
          await release.promise;
        }
        return emptyPlugin(reference);
      },
    });
    const dependency = await select(platform, "dependency", "dependency");
    const root = await select(platform, "root", "root", { dependencies: { dependency: "*" } });
    const activation = platform.activate([root]);
    await entered.promise;
    allowed = false;
    release.resolve();
    await expect(activation).rejects.toThrow("revoked");
    expect(loaded).toEqual(["dependency", "root"]);
    expect(host.installation(dependency.id)).toBeUndefined();
    expect(host.installation(root.id)).toBeUndefined();
  });

  it("authorizes the activation of every loaded Artifact together", async () => {
    let waiting = 0;
    let concurrent = 0;
    await using platform = createPlatform({
      id: "concurrent-admission",
      host: createHost(),
      apiVersion: "1.0.0",
      load: memoryLoader([
        ["dependency", emptyPlugin("dependency")],
        ["root", emptyPlugin("root")],
      ]),
      async authorize({ operation }) {
        if (operation !== "activate") return;
        concurrent = Math.max(concurrent, ++waiting);
        await new Promise((resolve) => setTimeout(resolve, 0));
        waiting--;
      },
    });
    await select(platform, "dependency", "dependency");
    const root = await select(platform, "root", "root", { dependencies: { dependency: "*" } });
    await platform.activate([root]);
    expect(concurrent).toBe(2);
    expect(root.snapshot?.status).toBe("installed");
  });

  it("reauthorizes cached code before a new generation is committed", async () => {
    const plugin = emptyPlugin("sample");
    const load = vi.fn<() => typeof plugin>(() => plugin);
    const host = createHost();
    let allowActivation = false;
    const operations: string[] = [];
    await using platform = createPlatform({
      id: "policy",
      host,
      apiVersion: "1.0.0",
      load,
      authorize(request) {
        operations.push(request.operation);
        if (request.operation === "activate" && !allowActivation)
          throw new Error("activation denied");
      },
    });
    const registration = await select(platform, "sample", "one");
    await expect(platform.activate([registration])).rejects.toThrow("activation denied");
    expect(host.installation(registration.id)).toBeUndefined();
    allowActivation = true;
    await platform.activate([registration]);
    expect(load).toHaveBeenCalledTimes(1);
    expect(operations).toEqual(["load", "activate", "activate"]);
  });

  it.each(["update", "remove"] as const)(
    "authorizes the committed consumer revision before a provider %s restarts it",
    async (command) => {
      await using host = createHost();
      const setup = vi.fn<() => void>();
      const consumer = definePlugin({
        name: "consumer",
        requires: { value: optional(VALUE) },
        setup,
      });
      const modules = new Map<string, AnyPlugin>([
        ["provider1", valuePlugin("provider", 1)],
        ["provider2", valuePlugin("provider", 2)],
        ["consumer1", consumer],
      ]);
      const admitted: string[] = [];
      let deny = false;
      await using platform = createPlatform({
        id: "rebind",
        host,
        apiVersion: "1.0.0",
        load: memoryLoader(modules),
        authorize({ operation, origin }) {
          if (operation !== "activate") return;
          admitted.push(origin.manifest.name + "/" + origin.revision);
          if (deny && origin.manifest.name === "consumer") throw new Error("consumer denied");
        },
      });
      const provider = await select(platform, "provider", "provider1");
      const registration = await select(platform, "consumer", "consumer1");
      await host.start();
      await platform.activate([provider, registration]);
      await platform.select([add(platform, "consumer", "consumer2", "2.0.0")]);
      await platform.select([add(platform, "provider", "provider2", "2.0.0")]);
      const change = () =>
        command === "update"
          ? platform.activate([provider])
          : platform.activate([], { remove: [provider] });
      admitted.length = 0;
      deny = true;
      const before = host.stateRevision;
      await expect(change()).rejects.toThrow("consumer denied");
      expect(admitted).toEqual(
        command === "update" ? ["provider/2.0.0", "consumer/1.0.0"] : ["consumer/1.0.0"],
      );
      expect(host.stateRevision).toBe(before);
      expect(setup).toHaveBeenCalledTimes(1);
      expect(await host.use(VALUE, (value) => value.value)).toBe(1);
      deny = false;
      await change();
      expect(setup).toHaveBeenCalledTimes(2);
      expect(registration.snapshot?.activeOrigin?.revision).toBe("1.0.0");
    },
  );

  it.each([false, true])(
    "admits each owned candidate once in Core order (running=%s)",
    async (running) => {
      await using host = createHost();
      const admitted: string[] = [];
      const reader = definePlugin({
        name: "reader",
        requires: { value: optional(VALUE) },
        setup() {},
      });
      await using platform = createPlatform({
        id: "planned-order",
        host,
        apiVersion: "1.0.0",
        load: memoryLoader([
          ["reader", reader],
          ["writer", valuePlugin("writer", 2)],
        ]),
        authorize({ operation, origin }) {
          if (operation === "activate") admitted.push(origin.manifest.name);
        },
      });
      const unowned = await select(platform, "native", "unused");
      const native = host.change();
      native.install(unowned.id, { plugin: reader });
      await host.apply(await host.plan(native));
      if (running) await host.start();

      const consumer = await select(platform, "reader", "reader");
      const writer = await select(platform, "writer", "writer");
      await platform.activate([consumer, writer]);
      expect(admitted).toEqual(running ? ["writer", "reader"] : ["reader", "writer"]);
      expect(unowned.installation).toBeUndefined();
      if (!running) await host.start();
      expect(await host.use(VALUE, (value) => value.value)).toBe(2);
    },
  );

  it("rejects an already retired plan before reading a later committed origin", async () => {
    await using host = createHost();
    const consumer = definePlugin({
      name: "consumer",
      requires: { value: optional(VALUE) },
      setup() {},
    });
    let beforeDelivery: (() => Promise<void>) | undefined;
    let stale: unknown;
    const authorize = vi.fn<() => void>();
    await using platform = createPlatform({
      id: "retired",
      host: {
        ...host,
        get status() {
          return host.status;
        },
        get stateRevision() {
          return host.stateRevision;
        },
        async plan(...args) {
          const plan = await host.plan(...args);
          if (beforeDelivery) {
            const commit = beforeDelivery;
            beforeDelivery = undefined;
            await commit();
            stale = plan.revisionSignal.reason;
          }
          return plan;
        },
      },
      apiVersion: "1.0.0",
      load: memoryLoader([
        ["reader", consumer],
        ["writer", valuePlugin("provider", 1)],
      ]),
      authorize,
    });
    const reader = await select(platform, "consumer", "reader");
    const writer = await select(platform, "provider", "writer");
    await host.start();
    await platform.activate([reader]);
    beforeDelivery = async () => {
      const change = host.change();
      change.replace(reader.installation!, { plugin: consumer });
      await host.apply(await host.plan(change));
      authorize.mockClear();
    };
    const rejection = platform.activate([writer]);
    await expect(rejection).rejects.toMatchObject({ code: "PLAN_STALE" });
    await expect(rejection).rejects.toBe(stale);
    expect(authorize).not.toHaveBeenCalled();
    expect(writer.installation).toBeUndefined();
  });

  it.each([
    { origin: undefined, code: "ARTIFACT_IDENTITY" },
    {
      origin: {
        kind: "artifact",
        platformId: "test",
        revision: "external",
        manifest: { name: "consumer", version: "1.0.0", apiVersion: "^2" },
      },
      code: "API_INCOMPATIBLE",
    },
  ])(
    "refuses an indirect restart without an admissible committed origin ($code)",
    async ({ origin, code }) => {
      const setup = vi.fn<() => void>();
      const consumer = definePlugin({
        name: "consumer",
        requires: { value: optional(VALUE) },
        setup,
      });
      const { host, platform } = fixture([
        ["consumer", consumer],
        ["provider", valuePlugin("provider", 1)],
      ]);
      const registration = await select(platform, "consumer", "consumer");
      const provider = await select(platform, "provider", "provider");
      await host.start();
      await platform.activate([registration]);
      const external = host.change();
      external.replace(registration.installation!, { plugin: consumer, ...(origin && { origin }) });
      await host.apply(await host.plan(external));
      const before = host.stateRevision;
      const generations = setup.mock.calls.length;
      await expect(platform.activate([provider])).rejects.toMatchObject({ code });
      expect(host.stateRevision).toBe(before);
      expect(provider.installation).toBeUndefined();
      expect(setup).toHaveBeenCalledTimes(generations);
      await platform.activate([provider, registration]);
      expect(registration.snapshot?.activeOrigin?.revision).toBe("1.0.0");
      await platform[Symbol.asyncDispose]();
      await host.stop();
    },
  );

  it.each([
    null,
    5,
    {},
    { default: emptyPlugin("sample") },
    {
      get name() {
        throw new Error("getter");
      },
    },
  ])("rejects invalid loaded declarations", async (declaration) => {
    const host = createHost();
    await using platform = createPlatform({
      id: "invalid-module",
      host,
      apiVersion: "1.0.0",
      load: () => declaration,
    });
    const registration = await select(platform, "sample", "one");
    await expect(platform.activate([registration])).rejects.toMatchObject({
      code: "MODULE_INVALID",
    });
    expect(host.installation(registration.id)).toBeUndefined();
  });

  it("loads an activation's Artifacts together and stops waiting for them after a failure", async () => {
    const failure = new Error("dependency unavailable");
    let rootSignal: AbortSignal | undefined;
    await using platform = createPlatform({
      id: "concurrent-load",
      host: createHost(),
      apiVersion: "1.0.0",
      async load(reference: string, signal: AbortSignal) {
        if (reference === "root") {
          rootSignal = signal;
          return new Promise<never>(() => {});
        }
        await new Promise((resolve) => setTimeout(resolve, 0));
        throw failure;
      },
    });
    const dependency = await select(platform, "dependency", "dependency");
    const root = await select(platform, "root", "root", { dependencies: { dependency: "*" } });
    await expect(platform.activate([root])).rejects.toMatchObject({
      code: "MODULE_LOAD_FAILED",
      cause: failure,
    });
    expect(rootSignal?.aborted).toBe(true);
    expect(dependency.snapshot?.status).toBe("failed");
    expect(root.snapshot?.status).toBe("failed");
  });

  it("rejects a valid Plugin with a different authorized identity", async () => {
    const { platform } = fixture([["one", emptyPlugin("other")]]);
    const registration = await select(platform, "sample", "one");
    await expect(platform.activate([registration])).rejects.toMatchObject({
      code: "ARTIFACT_IDENTITY",
    });
    await platform[Symbol.asyncDispose]();
  });

  it("keeps the Loader rejection and its readable causes when one diagnostic field throws", async () => {
    const child = Object.defineProperty(new Error("child"), "code", {
      get() {
        throw new Error("unreadable field");
      },
    });
    const reason = new Error("delivery failed", { cause: child });
    await using host = createHost();
    await using platform = createPlatform({
      id: "loader-failure",
      host,
      apiVersion: "1.0.0",
      load() {
        throw reason;
      },
    });
    const registration = await select(platform, "sample", "one");
    const failure = await platform.activate([registration]).catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: "MODULE_LOAD_FAILED" });
    expect((failure as Error).cause).toBe(reason);
    expect(registration.snapshot?.status).toBe("failed");
    expect(registration.snapshot?.error?.cause).toMatchObject({
      message: "delivery failed",
      cause: { name: "UnreadableError" },
    });
  });

  it("delivers the loader's complete reason and publishes a bounded Registration snapshot", async () => {
    const primary = new Error("load error ".repeat(20000));
    const host = createHost();
    await using platform = createPlatform({
      id: "loader-failure",
      host,
      apiVersion: "1.0.0",
      load() {
        throw primary;
      },
    });
    const registration = await select(platform, "sample", "one");
    const rejected = await platform.activate([registration]).catch((error: unknown) => error);
    expect((rejected as Error).cause).toBe(primary);
    const snapshot = platform.diagnostics.get().registrations.sample!.error!;
    expect(snapshot).toBe(registration.snapshot?.error);
    const serialized = JSON.parse(JSON.stringify(snapshot));
    expect(serialized.truncated).toBe(true);
    expect(primary.message.startsWith(serialized.cause.message)).toBe(true);
    expect(serialized.cause.message.length).toBeGreaterThan(0);
    expect(serialized.cause.message.length).toBeLessThan(primary.message.length);
  });

  it("preserves Loader failure causes and keeps diagnostics serializable", async () => {
    const reason = { privateResource: () => undefined };
    await using platform = createPlatform({
      id: "failure",
      host: createHost(),
      apiVersion: "1.0.0",
      load() {
        throw reason;
      },
    });
    const registration = await select(platform, "sample", "one");
    await expect(platform.activate([registration])).rejects.toMatchObject({
      code: "MODULE_LOAD_FAILED",
      cause: reason,
    });
    const json = JSON.stringify(platform.diagnostics.get());
    expect(json).not.toContain("privateResource");
    const stored = JSON.parse(json).registrations.sample.error;
    expect(stored).toEqual(registration.snapshot?.error);
    expect(stored).toMatchObject({
      name: "PlatformError",
      code: "MODULE_LOAD_FAILED",
      message: "Failed to load Artifact 'sample'",
      cause: { name: "NonError", message: "Non-Error object omitted" },
    });
  });
});

it("plans deep delivery closures without consuming the JS call stack or copying every ancestor path", () => {
  const records = new Map<string, RegistrationRecord<string>>();
  const { catalog } = fixture().platform;
  const count = 9000;
  for (let index = 0; index < count; index++) {
    const name = String(index);
    records.set(
      name,
      new RegistrationRecord(
        "deep",
        catalog.add({
          revision: "one",
          configuration: undefined,
          reference: name,
          manifest: {
            name,
            version: "1.0.0",
            apiVersion: "*",
            activation: [],
            permissions: [],
            dependencies: index + 1 === count ? {} : { [String(index + 1)]: "*" },
          },
        }),
        { operation: () => undefined },
      ),
    );
  }
  const root = records.get("0")!;
  const preview = new ActivationPlan(records, [root]).preview();
  expect(preview.blockers).toEqual([]);
  expect(preview.selections).toHaveLength(count);
  expect(preview.selections[0]?.registrationId).toBe(records.get(String(count - 1))!.id);
  expect(preview.selections.at(-1)?.registrationId).toBe(root.id);
  const last = records.get(String(count - 1))!;
  const artifact = last.selectedArtifact;
  last.select(
    catalog.add({
      reference: artifact.reference,
      revision: "two",
      manifest: { ...artifact.origin.manifest, dependencies: { [String(count - 2)]: "*" } },
    }),
  );
  expect(new ActivationPlan(records, [root]).preview().blockers[0]?.dependencyPath).toEqual(
    [count - 1, count - 2, count - 1].map(String),
  );
});

it("does not mark an installed selected root as failed because another root failed", async () => {
  const { platform } = fixture([["good", emptyPlugin("good")]]);
  const good = await select(platform, "good", "good");
  const bad = await select(platform, "bad", "missing");
  await platform.activate([good]);
  await expect(platform.activate([good, bad])).rejects.toMatchObject({
    code: "MODULE_LOAD_FAILED",
  });
  expect(good.snapshot?.status).toBe("installed");
  expect(good.snapshot?.error).toBeUndefined();
  expect(bad.snapshot?.status).toBe("failed");
  await platform[Symbol.asyncDispose]();
});

it("validates cycles in retained committed origins as well as the selected closure", async () => {
  const { host, platform } = fixture([
    ["existing", emptyPlugin("existing")],
    ["new", emptyPlugin("new")],
  ]);
  const existing = await select(platform, "existing", "existing");
  const next = await select(platform, "new", "new");
  await platform.activate([existing]);
  const change = host.change();
  change.replace(existing.installation!, {
    plugin: emptyPlugin("existing"),
    origin: {
      kind: "artifact",
      platformId: platform.id,
      revision: "external",
      manifest: { name: "existing", version: "1.0.0", dependencies: { existing: "*" } },
    },
  });
  await host.apply(await host.plan(change));
  expect(platform.preview([next]).blockers).toEqual([
    expect.objectContaining({
      code: "REGISTRATION_CYCLE",
      dependencyPath: ["existing", "existing"],
    }),
  ]);
  await expect(platform.activate([next])).rejects.toMatchObject({ code: "REGISTRATION_CYCLE" });
  await platform.activate([next], { remove: [existing] });
  await platform[Symbol.asyncDispose]();
});

it("reconciles contradictory committed metadata instead of validating dependencies against a fictional reuse", async () => {
  const { host, platform } = fixture([
    ["dependency-module", valuePlugin("dependency", 2)],
    ["root", emptyPlugin("root")],
  ]);
  const dependency = await select(platform, "dependency", "dependency-module", {
    version: "2.0.0",
  });
  const root = await select(platform, "root", "root", { dependencies: { dependency: "^2.0.0" } });
  await host.start();
  await platform.activate([dependency]);
  const change = host.change();
  change.replace(dependency.installation!, {
    plugin: valuePlugin("native", 1),
    origin: {
      ...dependency.snapshot!.activeOrigin!,
      manifest: { name: dependency.name, version: "1.0.0" },
    },
  });
  await host.apply(await host.plan(change));
  expect(dependency.snapshot?.activeOrigin?.manifest.version).toBe("1.0.0");
  expect(platform.preview([root]).selections[0]?.action).toBe("update");
  await platform.activate([root]);
  expect(dependency.snapshot?.activeOrigin?.manifest.version).toBe("2.0.0");
  expect(await host.use(VALUE, (value) => value.value)).toBe(2);
  await platform[Symbol.asyncDispose]();
  await host.stop();
});

it("treats different dependency and trigger orders as the same committed descriptor", async () => {
  const { host, platform } = fixture(
    new Map(["a", "b", "sample"].map((name) => [name, emptyPlugin(name)])),
  );
  for (const name of ["a", "b"]) await select(platform, name, name);
  const sample = await select(platform, "sample", "sample", {
    dependencies: { b: "*", a: "*" },
    activation: ["b", "a"],
  });
  await platform.activate([sample]);
  const change = host.change();
  const origin = sample.snapshot!.activeOrigin!;
  change.replace(sample.installation!, {
    plugin: emptyPlugin("sample"),
    origin: {
      ...origin,
      manifest: { ...origin.manifest, dependencies: { a: "*", b: "*" }, activation: ["a", "b"] },
    },
  });
  await host.apply(await host.plan(change));
  expect(platform.preview([sample]).selections.at(-1)?.action).toBe("reuse");
  await platform[Symbol.asyncDispose]();
});
