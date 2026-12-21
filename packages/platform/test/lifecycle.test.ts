import { setImmediate } from "node:timers/promises";
import { createCancellation, createHost, definePlugin } from "dougong";
import { describe, expect, it, vi } from "vitest";
import { createPlatform, memoryLoader, type Platform, type Registration } from "../src/index";
import { add, emptyPlugin, fixture, select, VALUE, valuePlugin } from "./fixtures";

describe("Platform lifecycle", () => {
  it("exposes every operation as a standalone function", async () => {
    const { host, platform } = fixture([["sample", emptyPlugin("sample")]]);
    const {
      registrations,
      sessionSignal,
      preview,
      activate,
      [Symbol.asyncDispose]: dispose,
    } = platform;
    const session = sessionSignal();
    const registration = await select(platform, "sample", "sample");
    await host.start();
    expect(registrations()).toEqual([registration]);
    expect(preview([registration]).blockers).toEqual([]);
    await activate([registration]);
    expect(registration.snapshot?.status).toBe("installed");
    await activate([], { remove: [registration] });
    expect(registration.snapshot).toBeUndefined();
    expect(sessionSignal()).toBe(session);
    await dispose();
    expect(session.aborted).toBe(true);
    expect(sessionSignal).toThrow(expect.objectContaining({ code: "PLATFORM_UNAVAILABLE" }));
    expect(platform.status).toBe("disposed");
  });

  it("disposes through the standard resource protocol and detaches its views", async () => {
    const { host, platform } = fixture([["sample", emptyPlugin("sample")]]);
    const registration = await select(platform, "sample", "sample");
    const view = platform.diagnostics;
    const notifications: string[] = [];
    using _subscription = view.subscribe(() => notifications.push(view.get().status));
    await host.start();
    await platform.activate([registration]);
    notifications.length = 0;
    await platform[Symbol.asyncDispose]();
    expect([...new Set(notifications)]).toEqual(["disposing", "disposed"]);
    expect(view.get().status).toBe("disposed");
    expect(view.get().registrations).toEqual({});
    expect(registration.name).toBe("sample");
    expect(registration.snapshot).toBeUndefined();
    expect(registration.snapshot?.activeOrigin).toBeUndefined();
    expect(() => registration.selectedArtifact).toThrow(
      expect.objectContaining({ code: "REGISTRATION_UNAVAILABLE" }),
    );
    expect(() =>
      platform.catalog.add({
        revision: "late",
        manifest: { name: "late", version: "1.0.0" },
        reference: "late",
      }),
    ).toThrow(expect.objectContaining({ code: "PLATFORM_UNAVAILABLE" }));
    expect(() => platform.preview([])).toThrow(
      expect.objectContaining({ code: "PLATFORM_UNAVAILABLE" }),
    );
    await expect(platform.activate([])).rejects.toMatchObject({ code: "PLATFORM_UNAVAILABLE" });
    await platform[Symbol.asyncDispose]();
    await host.stop();
  });

  it("rejects disposal during setup and joins repeated disposal once the handoff ends", async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const cleanup = vi.fn<() => void>();
    const plugin = definePlugin({
      name: "sample",
      async setup({ lifetime }) {
        lifetime.defer(cleanup);
        entered.resolve();
        await release.promise;
      },
    });
    const { host, platform } = fixture([["one", plugin]]);
    const registration = await select(platform, "sample", "one");
    await host.start();
    const activation = platform.activate([registration]);
    await entered.promise;
    const session = platform.sessionSignal();
    await expect(platform[Symbol.asyncDispose]()).rejects.toMatchObject({ code: "PLATFORM_BUSY" });
    expect(platform.status).toBe("active");
    expect(session.aborted).toBe(false);
    release.resolve();
    await activation;
    const first = platform[Symbol.asyncDispose]();
    expect(platform[Symbol.asyncDispose]()).toBe(first);
    expect(platform.status).toBe("disposing");
    expect(session.aborted).toBe(true);
    expect(platform.sessionSignal).toThrow(
      expect.objectContaining({ code: "PLATFORM_UNAVAILABLE" }),
    );
    await expect(platform.select([registration.selectedArtifact])).rejects.toThrow(
      expect.objectContaining({ code: "PLATFORM_UNAVAILABLE" }),
    );
    await first;
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(platform.status).toBe("disposed");
    await host.stop();
  });

  it("reports removal while Core is still releasing the committed installation", async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const plugin = definePlugin({
      name: "sample",
      setup({ lifetime }) {
        lifetime.defer(async () => {
          entered.resolve();
          await release.promise;
        });
      },
    });
    const { host, platform } = fixture([["one", plugin]]);
    const registration = await select(platform, "sample", "one");
    await host.start();
    await platform.activate([registration]);
    const removing = platform.activate([], { remove: [registration] });
    await entered.promise;
    expect(registration.snapshot?.status).toBe("removing");
    expect(platform.diagnostics.get().registrations.sample?.status).toBe("removing");
    release.resolve();
    await removing;
    expect(registration.snapshot).toBeUndefined();
    expect(registration.name).toBe("sample");
    expect(registration.snapshot?.error).toBeUndefined();
    await platform[Symbol.asyncDispose]();
    await host.stop();
  });

  it("abandons a cancelled Loader result without executing its Plugin", async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const setup = vi.fn<() => void>();
    const host = createHost();
    const platform = createPlatform({
      id: "late",
      host,
      apiVersion: "1.0.0",
      async load() {
        entered.resolve();
        await release.promise;
        return definePlugin({ name: "sample", setup });
      },
    });
    const registration = await select(platform, "sample", "one");
    const result = platform.activate([registration]).catch((error: unknown) => error);
    await entered.promise;
    await platform[Symbol.asyncDispose]();
    expect(await result).toBeInstanceOf(Error);
    release.resolve();
    await setImmediate();
    expect(setup).not.toHaveBeenCalled();
    expect(host.installation(registration.id)).toBeUndefined();
  });

  it("admits a new activation after a Service borrow prevents disposal", async () => {
    const { host, platform } = fixture([
      ["one", valuePlugin("sample", 1)],
      ["two", valuePlugin("sample", 2)],
    ]);
    const registration = await select(platform, "sample", "one");
    try {
      await platform.activate([registration]);
      await host.start();
      await host.use(VALUE, async () => {
        const previous = platform.sessionSignal();
        await expect(platform[Symbol.asyncDispose]()).rejects.toMatchObject({ code: "HOST_BUSY" });
        expect(platform.status).toBe("active");
        expect(previous.aborted).toBe(true);
        expect(platform.sessionSignal().aborted).toBe(false);
      });
      await platform.select([add(platform, "sample", "two", "2.0.0")]);
      await platform.activate([registration]);
      expect(registration.snapshot?.activeOrigin?.revision).toBe("2.0.0");
      expect(await host.use(VALUE, ({ value }) => value)).toBe(2);
    } finally {
      await platform[Symbol.asyncDispose]();
      await host.stop();
    }
    expect(platform.status).toBe("disposed");
  });

  it("admits work from the first active notification after Core refuses disposal", async () => {
    const { host, platform } = fixture([["one", valuePlugin("sample", 1)]]);
    await using _host = host;
    await using _platform = platform;
    await select(platform, "sample", "one");
    await host.start();
    await platform.activate("startup");

    const observed: (string | undefined)[] = [];
    let activation: Promise<unknown> | undefined;
    using _subscription = platform.diagnostics.subscribe(() => {
      const snapshot = platform.diagnostics.get();
      if (snapshot.status !== "active") return;
      observed.push(snapshot.registrations.sample?.status);
      activation ??= platform.activate("startup").catch((error: unknown) => error);
    });

    await host.use(VALUE, async () => {
      await expect(platform[Symbol.asyncDispose]()).rejects.toMatchObject({ code: "HOST_BUSY" });
    });
    await expect(activation).resolves.toBeUndefined();
    expect(observed).toEqual(["installed", "activating", "installed"]);
  });

  it("retains ownership when Core rejects removal", async () => {
    const SERVICE = definePlugin({
      name: "sample",
      setup({ lifetime }) {
        lifetime.defer(() => {
          throw new Error("release failed");
        });
      },
    });
    const { host, platform } = fixture([["one", SERVICE]]);
    const registration = await select(platform, "sample", "one");
    await host.start();
    await platform.activate([registration]);
    await expect(platform[Symbol.asyncDispose]()).rejects.toMatchObject({
      code: "HOST_QUARANTINED",
    });
    expect(platform.status).toBe("active");
    expect(host.status).toBe("quarantined");
    expect(registration.snapshot?.status).toBe("quarantined");
    expect(registration.selectedArtifact.origin.manifest.name).toBe("sample");
    const available = platform.catalog.add({
      revision: "new",
      reference: "new",
      manifest: { name: "sample", version: "2.0.0" },
    });
    expect(platform.catalog.get("sample", "new")).toBe(available);
    platform.catalog.remove(available);
  });

  it("refuses to remove a dependency that an installed artifact still requires", async () => {
    const { platform } = fixture([
      ["dependency", emptyPlugin("dependency")],
      ["root", emptyPlugin("root")],
    ]);
    const dependency = await select(platform, "dependency", "dependency");
    const root = await select(platform, "root", "root", { dependencies: { dependency: "*" } });
    await platform.activate([root]);
    await expect(platform.activate([], { remove: [dependency] })).rejects.toMatchObject({
      code: "REGISTRATION_DEPENDENCY_INACTIVE",
    });
    expect(dependency.snapshot?.status).toBe("installed");
    await platform.activate([], { remove: [dependency, root] });
    expect(dependency.snapshot).toBeUndefined();
    expect(root.snapshot).toBeUndefined();
    await platform[Symbol.asyncDispose]();
  });

  it("places installations in an explicit Group and checks ownership before loading", async () => {
    const host = createHost();
    const initial = host.change();
    initial.group("extensions");
    await host.apply(await host.plan(initial));
    const group = host.group("extensions")!;
    const load = vi.fn<() => ReturnType<typeof emptyPlugin>>(() => emptyPlugin("sample"));
    await using platform = createPlatform({
      id: "group",
      host,
      group,
      apiVersion: "1.0.0",
      load,
    });
    const registration = await select(platform, "sample", "one");
    await platform.activate([registration]);
    expect(registration.installation?.groupId).toBe("extensions");
    const change = host.change();
    change.removeGroup(group);
    await host.apply(await host.plan(change));
    const calls = load.mock.calls.length;
    await expect(platform.activate([registration])).rejects.toMatchObject({
      code: "PLATFORM_UNAVAILABLE",
    });
    expect(load).toHaveBeenCalledTimes(calls);
    await platform.activate([], { remove: [registration] });
  });

  it("rejects an uncommitted or foreign Group at construction", () => {
    const host = createHost();
    const group = host.change().group("pending");
    expect(() =>
      createPlatform({
        id: "group",
        host,
        group,
        apiVersion: "1.0.0",
        load: memoryLoader([]),
      }),
    ).toThrow("committed");
  });

  it.each(["", " event", "event ", null])(
    "validates activation event %j before dispatch",
    async (event) => {
      const { platform } = fixture();
      expect(() => platform.preview(event as never)).toThrow(TypeError);
      await expect(platform.activate(event as never)).rejects.toThrow(TypeError);
    },
  );

  it("activates every matching root in one batch", async () => {
    const { host, platform } = fixture([
      ["one", emptyPlugin("one")],
      ["two", emptyPlugin("two")],
      ["other", emptyPlugin("other")],
    ]);
    const one = await select(platform, "one", "one");
    const two = await select(platform, "two", "two");
    const other = await select(platform, "other", "other", { activation: ["other"] });
    const before = host.stateRevision;
    expect(platform.preview("startup")).toEqual(platform.preview([one, two]));
    expect(platform.preview("missing").selections).toEqual([]);
    expect(host.stateRevision).toBe(before);
    await platform.activate("startup");
    expect(host.stateRevision).toBe(before + 1);
    expect(one.snapshot?.status).toBe("installed");
    expect(two.snapshot?.status).toBe("installed");
    expect(other.snapshot?.status).toBe("selected");
    expect(await platform.activate("missing")).toBeUndefined();
    await platform[Symbol.asyncDispose]();
  });

  it("rejects foreign registration handles and malformed options", async () => {
    const one = fixture().platform;
    const two = fixture().platform;
    const registration = await select(one, "sample", "one");
    await expect(one.activate([{ ...registration } as never])).rejects.toMatchObject({
      code: "REGISTRATION_FOREIGN",
    });
    await expect(two.activate([registration])).rejects.toMatchObject({
      code: "REGISTRATION_FOREIGN",
    });
    await expect(one.activate(null as never)).rejects.toThrow("array");
    expect(() => one.preview(null as never)).toThrow("array");
    expect(() => one.preview([registration], { remove: {} } as never)).toThrow("array");
    const controller = createCancellation();
    controller.abort();
    await expect(one.activate([registration], { signal: controller.signal })).rejects.toBe(
      controller.signal.reason,
    );
    await one[Symbol.asyncDispose]();
    await two[Symbol.asyncDispose]();
  });

  it.each([
    null,
    { unknown: true },
    { id: "" },
    { load: {} },
    { authorize: {} },
    { onError: () => {} },
  ])("validates Platform constructor capabilities", (override) => {
    const options = {
      id: "validation",
      host: createHost(),
      apiVersion: "1.0.0",
      load: memoryLoader([]),
    };
    expect(() =>
      createPlatform(override === null ? (null as never) : ({ ...options, ...override } as never)),
    ).toThrow(TypeError);
  });
});

it.each(["remove", "dispose"] as const)(
  "projects the real %s command while Core releases an Installation",
  async (action) => {
    const holdLoad = Promise.withResolvers<void>();
    const loading = Promise.withResolvers<void>();
    const holdCleanup = Promise.withResolvers<void>();
    const cleaning = Promise.withResolvers<void>();
    const plugin = definePlugin({
      name: "sample",
      setup({ lifetime }) {
        lifetime.defer(() => {
          cleaning.resolve();
          return holdCleanup.promise;
        });
      },
    });
    const host = createHost();
    const platform = createPlatform({
      id: "real-release",
      host,
      apiVersion: "1.0.0",
      async load(reference: string) {
        if (reference === "two") {
          loading.resolve();
          await holdLoad.promise;
        }
        return plugin;
      },
    });
    await host.start();
    const registration = await select(platform, "sample", "one");
    await platform.activate([registration]);
    await platform.select([add(platform, "sample", "two", "2.0.0")]);
    const preparing = platform.activate([registration]).catch((error: unknown) => error);
    await loading.promise;
    const closing =
      action === "remove"
        ? platform.activate([], { remove: [registration] })
        : platform[Symbol.asyncDispose]();
    try {
      await cleaning.promise;
      expect(registration.snapshot?.status).toBe("removing");
      expect(platform.diagnostics.get().registrations.sample?.status).toBe("removing");
    } finally {
      holdCleanup.resolve();
      holdLoad.resolve();
      await closing;
      await preparing;
      await platform[Symbol.asyncDispose]();
      await host.stop();
    }
  },
);

it("lets an activation policy await disposal without joining its own callback", async () => {
  const host = createHost();
  const completed = Promise.withResolvers<void>();
  const platform = createPlatform({
    id: "policy-disposal",
    host,
    apiVersion: "1.0.0",
    load: memoryLoader([["one", emptyPlugin("sample")]]),
    async authorize({ operation }) {
      if (operation === "activate") {
        await platform[Symbol.asyncDispose]();
        completed.resolve();
      }
    },
  });
  const registration = await select(platform, "sample", "one");
  await expect(platform.activate([registration])).rejects.toMatchObject({ name: "AbortError" });
  await completed.promise;
  expect(registration.snapshot).toBeUndefined();
  expect(host.installation(registration.id)).toBeUndefined();
});

it.each(["validation", "admission", "setup", "release"] as const)(
  "rejects commands that would await their own %s callback",
  async (phase) => {
    let platform!: Platform<string>;
    let registration!: Registration<string>;
    let outcome: unknown;
    const probe = async () => {
      const attempt =
        phase === "release"
          ? platform[Symbol.asyncDispose]()
          : phase === "setup"
            ? platform.activate([], { remove: [registration] })
            : phase === "admission"
              ? platform.activate([])
              : platform.select([registration.selectedArtifact]);
      outcome = await Promise.race([
        attempt.then(
          () => "resolved",
          (error: unknown) => error,
        ),
        setImmediate().then(() => "blocked on itself"),
      ]);
    };
    const plugin = definePlugin({
      name: "sample",
      configuration: {
        "~standard": {
          version: 1,
          vendor: "test",
          async validate(input) {
            if (phase === "validation") await probe();
            return { value: input };
          },
        },
      },
      async setup({ lifetime }) {
        if (phase === "setup") await probe();
        if (phase === "release") lifetime.defer(probe);
      },
    });
    await using host = createHost();
    platform = createPlatform({
      id: "reentry",
      host,
      apiVersion: "1.0.0",
      load: () => plugin,
      async authorize({ operation }) {
        if (phase === "admission" && operation === "activate") await probe();
      },
    });
    await host.start();
    registration = await select(platform, "sample", "one");
    await platform.activate([registration]);
    await platform[Symbol.asyncDispose]();
    expect(outcome).toMatchObject({ code: "PLATFORM_BUSY", details: { outcome: "rejected" } });
  },
);
