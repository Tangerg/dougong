import {
  createCancellation,
  createHost,
  definePlugin,
  type AnyPlugin,
  type CancellationSignal,
} from "dougong";
import { optional, service } from "dougong/contracts";
import { describe, expect, it, vi } from "vitest";
import { createPlatform, memoryLoader, type Platform } from "../src/index";
import { add, emptyPlugin, fixture, select, VALUE, valuePlugin } from "./fixtures";

describe("activation compilation", () => {
  it("matches events in current registration order through additions, removals and reinsertion", async () => {
    const { platform } = fixture([
      ["first", emptyPlugin("first")],
      ["second", emptyPlugin("second")],
    ]);
    await using _platform = platform;
    const first = await select(platform, "first", "first", { activation: ["open", "edit"] });
    const original = first.selectedArtifact;
    expect(platform.preview("open")).toEqual(platform.preview([first]));
    const second = await select(platform, "second", "second", { activation: ["open"] });
    expect(platform.preview("open")).toEqual(platform.preview([first, second]));
    await platform.activate("edit");
    expect(first.installation).toBeDefined();
    expect(second.installation).toBeUndefined();

    await platform.activate([], { remove: [first] });
    expect(platform.preview("open")).toEqual(platform.preview([second]));
    expect(platform.preview("edit").selections).toEqual([]);
    const [added] = await platform.select([original]);
    expect(added).not.toBe(first);
    expect(platform.preview("open")).toEqual(platform.preview([second, added]));
    await platform.activate("open");
    expect(added.installation).toBeDefined();
    expect(second.installation).toBeDefined();
  });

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

  it.each([
    { dependencies: { provider: "^2" }, code: "REGISTRATION_DEPENDENCY_INCOMPATIBLE" },
    { dependencies: { provider: "*", extra: "*" }, code: "REGISTRATION_DEPENDENCY_MISSING" },
  ])(
    "checks changed dependencies even at the same version ($code)",
    async ({ dependencies, code }) => {
      const { host, platform } = fixture([
        ["provider", emptyPlugin("provider")],
        ["consumer", emptyPlugin("consumer")],
      ]);
      await select(platform, "provider", "provider");
      const consumer = await select(platform, "consumer", "consumer", {
        dependencies: { provider: "*" },
      });
      await platform.activate([consumer]);
      const original = consumer.selectedArtifact.origin;
      const revision = host.stateRevision;
      const next = platform.catalog.add({
        revision: "rebuilt",
        reference: "unloadable",
        manifest: { ...original.manifest, dependencies },
      });
      await platform.select([next]);
      expect(platform.preview([consumer]).blockers).toMatchObject([{ code }]);
      await expect(platform.activate([consumer])).rejects.toMatchObject({ code });
      expect(host.stateRevision).toBe(revision);
      expect(consumer.snapshot?.activeOrigin).toBe(original);
      await platform[Symbol.asyncDispose]();
    },
  );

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
    const entered: string[] = [];
    const ready = Promise.withResolvers<void>();
    await using platform = createPlatform({
      id: "concurrent-admission",
      host: createHost(),
      apiVersion: "1.0.0",
      load: memoryLoader([
        ["dependency", emptyPlugin("dependency")],
        ["root", emptyPlugin("root")],
      ]),
      async authorize({ operation, origin }) {
        if (operation !== "activate") return;
        entered.push(origin.manifest.name);
        if (entered.length === 2) ready.resolve();
        await ready.promise;
      },
    });
    await select(platform, "dependency", "dependency");
    const root = await select(platform, "root", "root", { dependencies: { dependency: "*" } });
    await platform.activate([root]);
    expect(entered.toSorted()).toEqual(["dependency", "root"]);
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

  it("requires fresh load admission when returning to a previously selected revision", async () => {
    let allowLoad = true;
    await using platform = createPlatform({
      id: "reselection",
      host: createHost(),
      apiVersion: "1.0.0",
      load: () => emptyPlugin("sample"),
      authorize({ operation }) {
        if (operation === "load" && !allowLoad) throw new Error("load denied");
      },
    });
    const first = add(platform, "sample", "one");
    const second = add(platform, "sample", "two", "2.0.0");
    const [registration] = await platform.select([first]);
    await platform.activate([registration]);
    await platform.select([second]);
    await platform.activate([registration]);
    allowLoad = false;
    await platform.select([first]);
    await expect(platform.activate([registration])).rejects.toThrow("load denied");
    expect(registration.snapshot?.activeOrigin).toEqual(second.origin);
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
          ["retired", emptyPlugin("retired")],
          ["writer", valuePlugin("writer", 2)],
        ]),
        authorize({ operation, origin }) {
          if (operation === "activate") admitted.push(origin.manifest.name);
        },
      });
      const unowned = await select(platform, "native", "unused");
      const retired = await select(platform, "retired", "retired");
      await platform.activate([retired]);
      const remove = host.change();
      remove.remove(retired.installation!);
      await host.apply(await host.plan(remove));
      const native = host.change();
      native.install(unowned.id, { plugin: reader });
      native.install(retired.id, { plugin: reader, origin: retired.selectedArtifact.origin });
      await host.apply(await host.plan(native));
      if (running) await host.start();
      admitted.length = 0;

      const consumer = await select(platform, "reader", "reader");
      const writer = await select(platform, "writer", "writer");
      await platform.activate([consumer, writer]);
      expect(admitted).toEqual(running ? ["writer", "reader"] : ["reader", "writer"]);
      expect(unowned.installation).toBeUndefined();
      expect(retired.installation).toBeUndefined();
      if (!running) await host.start();
      expect(await host.use(VALUE, (value) => value.value)).toBe(2);
    },
  );

  it.each([false, true])("rejects stale plans (cancelled=%s)", async (withdraw) => {
    await using host = createHost();
    using caller = createCancellation();
    const cancellation = new Error("caller withdrew");
    const consumer = definePlugin({
      name: "consumer",
      requires: { value: optional(VALUE) },
      setup() {},
    });
    let beforeDelivery: (() => Promise<void>) | undefined;
    let stale: unknown;
    const authorize = vi.fn<() => void>();
    const installation = vi.fn<typeof host.installation>(host.installation);
    await using platform = createPlatform({
      id: "retired",
      host: {
        ...host,
        installation,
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
      if (withdraw) caller.abort(cancellation);
      const change = host.change();
      change.replace(reader.installation!, { plugin: consumer });
      await host.apply(await host.plan(change));
      authorize.mockClear();
      installation.mockClear();
    };
    const failure = await platform
      .activate([writer], { signal: caller.signal })
      .catch((error: unknown) => error);
    expect(stale).toMatchObject({ code: "PLAN_STALE" });
    expect(failure).toBe(withdraw ? cancellation : stale);
    expect(writer.snapshot?.status).toBe(withdraw ? "selected" : "failed");
    expect(authorize).not.toHaveBeenCalled();
    expect(installation).not.toHaveBeenCalled();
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
    const loadingRoot = Promise.withResolvers<CancellationSignal>();
    await using platform = createPlatform({
      id: "concurrent-load",
      host: createHost(),
      apiVersion: "1.0.0",
      async load(reference: string, signal: CancellationSignal) {
        if (reference === "root") {
          loadingRoot.resolve(signal);
          return new Promise<never>(() => {});
        }
        await loadingRoot.promise;
        throw failure;
      },
    });
    const dependency = await select(platform, "dependency", "dependency");
    const root = await select(platform, "root", "root", { dependencies: { dependency: "*" } });
    await expect(platform.activate([root])).rejects.toMatchObject({
      code: "MODULE_LOAD_FAILED",
      cause: failure,
    });
    expect((await loadingRoot.promise).aborted).toBe(true);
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

  const unreadable = Object.defineProperty(new Error("child"), "code", {
    get() {
      throw new Error("unreadable field");
    },
  });
  it.each([
    [
      "an Error with an unreadable cause",
      new Error("delivery failed", { cause: unreadable }),
      { message: "delivery failed", cause: { name: "UnreadableError" } },
    ],
    [
      "a resource-bearing value",
      { privateResource: () => undefined },
      { name: "NonError", message: "Non-Error object omitted" },
    ],
    ["an oversized Error", new Error("load error ".repeat(20000)), { name: "Error" }],
  ])(
    "rejects with the Loader's complete %s and records a bounded serializable projection",
    async (_label, reason, cause) => {
      await using platform = createPlatform({
        id: "loader-failure",
        host: createHost(),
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
      const json = JSON.stringify(platform.diagnostics.get());
      expect(json.length).toBeLessThan(100_000);
      expect(json).not.toContain("privateResource");
      const stored = JSON.parse(json).registrations.sample.error;
      expect(stored).toEqual(registration.snapshot?.error);
      expect(stored).toMatchObject({
        name: "PlatformError",
        code: "MODULE_LOAD_FAILED",
        message: "Failed to load Artifact 'sample'",
        cause,
      });
    },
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

it("rechecks retained dependencies on reuse after a direct Host change", async () => {
  const { host, platform } = fixture(
    new Map(["provider", "consumer", "other"].map((name) => [name, emptyPlugin(name)])),
  );
  const provider = await select(platform, "provider", "provider");
  const consumer = await select(platform, "consumer", "consumer", {
    dependencies: { provider: "*" },
  });
  const other = await select(platform, "other", "other");
  await platform.activate([consumer, other]);
  const revision = host.stateRevision;
  expect(await platform.activate([other])).toBeUndefined();
  expect(host.stateRevision).toBe(revision);
  const change = host.change();
  change.remove(provider.installation!);
  await host.apply(await host.plan(change));
  const preview = platform.preview([other]);
  expect(preview.selections[0]?.action).toBe("reuse");
  expect(preview.blockers).toMatchObject([
    { code: "REGISTRATION_DEPENDENCY_INACTIVE", dependencyPath: ["consumer", "provider"] },
  ]);
  await expect(platform.activate([other])).rejects.toMatchObject({
    code: "REGISTRATION_DEPENDENCY_INACTIVE",
  });
  await expect(platform.activate("unmatched")).rejects.toMatchObject({
    code: "REGISTRATION_DEPENDENCY_INACTIVE",
  });
  await platform.activate([provider]);
  expect(platform.preview([other]).blockers).toEqual([]);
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
