import { setImmediate } from "node:timers/promises";
import { createHost, definePlugin, type CancellationSignal } from "dougong";
import { expect, it, vi } from "vitest";
import { installPlugin } from "../../../shared/test-support/plugins";
import { type Authorizer, createPlatform, type Loader } from "../src/index";
import { emptyPlugin, select } from "./fixtures";

it("rejects foreign cancellation before admission, even when already cancelled", async () => {
  await using host = createHost();
  const authorize = vi.fn<() => void>();
  const load = vi.fn<() => unknown>(() => emptyPlugin("sample"));
  await using platform = createPlatform({
    id: "signals",
    host,
    apiVersion: "1.0.0",
    load,
    authorize,
  });
  const registration = await select(platform, "sample", "one");
  const signal = AbortSignal.abort(new Error("external cancellation")) as never;
  await expect(platform.activate([registration], { signal })).rejects.toThrow(TypeError);
  expect(authorize).not.toHaveBeenCalled();
  expect(load).not.toHaveBeenCalled();
  expect(registration.installation).toBeUndefined();
});

it.each(["load", "activate"] as const)(
  "fails closed when a JavaScript policy returns a decision value during %s admission",
  async (phase) => {
    await using host = createHost();
    const setup = vi.fn<() => void>();
    const plugin = definePlugin({ name: "sample", setup });
    const load = vi.fn<() => typeof plugin>(() => plugin);
    await using platform = createPlatform({
      id: "invalid-policy",
      host,
      apiVersion: "1.0.0",
      load,
      authorize({ operation }) {
        return operation === phase
          ? ((phase === "load" ? false : Promise.resolve(false)) as never)
          : undefined;
      },
    });
    const registration = await select(platform, "sample", "one");
    await host.start();
    await expect(platform.activate([registration])).rejects.toThrow("Authorizer");
    expect(load).toHaveBeenCalledTimes(phase === "load" ? 0 : 1);
    expect(setup).not.toHaveBeenCalled();
    expect(registration.installation).toBeUndefined();
  },
);

it("rejects a quarantined destination before requesting admission or evaluating a module", async () => {
  const host = createHost();
  await installPlugin(host, {
    name: "x",
    setup({ lifetime }) {
      lifetime.defer(() => {
        throw new Error("unreleased");
      });
    },
  });
  const authorize = vi.fn<() => void>();
  const load = vi.fn<() => unknown>(() => emptyPlugin("sample"));
  await using platform = createPlatform({
    id: "destination",
    host,
    apiVersion: "1.0.0",
    load,
    authorize,
  });
  const registration = await select(platform, "sample", "one");
  await host.start();
  await expect(host.stop()).rejects.toMatchObject({ code: "HOST_QUARANTINED" });
  await expect(platform.activate([registration])).rejects.toMatchObject({
    code: "PLATFORM_UNAVAILABLE",
  });
  expect(authorize).not.toHaveBeenCalled();
  expect(load).not.toHaveBeenCalled();
  await platform.activate([], { remove: [registration] });
  expect(platform.registrations()).toEqual([]);
});

it("calls standalone callbacks and shares the Catalog origin through preview, admission and commit", async () => {
  const platformOptions = {
    load: vi.fn<(name: string) => unknown>(function (this: unknown, name) {
      expect(this).toBeUndefined();
      return emptyPlugin(name);
    }),
    authorize: vi.fn<Authorizer>(function (this: unknown) {
      expect(this).toBeUndefined();
    }),
  };
  await using platform = createPlatform({
    id: "adapters",
    host: createHost(),
    apiVersion: "1.0.0",
    ...platformOptions,
  });
  const record = await select(platform, "sample", "sample");
  const origin = record.selectedArtifact.origin;
  expect(platform.preview([record]).selections[0]?.origin).toBe(origin);
  expect(platform.diagnostics.get().registrations.sample?.selectedOrigin).toBe(origin);
  await platform.activate([record]);
  expect(record.snapshot?.activeOrigin).toBe(origin);
  expect(record.installation?.origin).toBe(origin);
  const requests = platformOptions.authorize.mock.calls.map(([request]) => request);
  expect(requests).toEqual([
    {
      origin,
      operation: "load",
    },
    {
      origin,
      operation: "activate",
    },
  ]);
  for (const request of requests) {
    expect(Object.isFrozen(request)).toBe(true);
    expect(request.origin).toBe(origin);
    expect(request.origin).not.toHaveProperty("reference");
    expect(request.origin).not.toHaveProperty("configuration");
  }
  expect(platformOptions.load).toHaveBeenCalledOnce();
});

it("keeps the captured callbacks for loading and final authorization", async () => {
  const refusal = new Error("Refused final admission");
  const replacementAuthorize = vi.fn<Authorizer>();
  const authorize = vi.fn<Authorizer>(({ operation }) => {
    if (operation === "activate") throw refusal;
    options.authorize = replacementAuthorize;
  });
  const loadModule = (name: string) => emptyPlugin(name);
  const load = vi.fn<typeof loadModule>(loadModule);
  const replacementLoad = vi.fn<typeof loadModule>(loadModule);
  const host = createHost();
  const options = { id: "adapters", host, apiVersion: "1.0.0", load, authorize };
  await using platform = createPlatform(options);
  const registration = await select(platform, "sample", "sample");
  options.load = replacementLoad;

  await expect(platform.activate([registration])).rejects.toBe(refusal);
  expect(authorize.mock.calls.map(([request]) => request.operation)).toEqual(["load", "activate"]);
  expect(load).toHaveBeenCalledOnce();
  expect(replacementAuthorize).not.toHaveBeenCalled();
  expect(replacementLoad).not.toHaveBeenCalled();
  expect(registration.installation).toBeUndefined();
});

it("exposes the committed Group removal to an interrupted loader", async () => {
  await using host = createHost();
  const initial = host.change();
  const group = initial.group("delivery");
  await host.apply(await host.plan(initial));
  await host.start();

  const entered = Promise.withResolvers<CancellationSignal>();
  const resume = Promise.withResolvers<void>();
  await using platform = createPlatform({
    id: "placement",
    host,
    group,
    apiVersion: "1.0.0",
    async load(name: string, signal) {
      if (name === "pending") {
        entered.resolve(signal);
        await resume.promise;
      }
      return emptyPlugin(name);
    },
  });
  const live = await select(platform, "live", "live");
  await platform.activate([live]);
  const pending = await select(platform, "pending", "pending");
  const attempt = platform.activate([pending]).catch((error: unknown) => error);
  const signal = await entered.promise;
  // An active view materializes the intermediate Host transition before commit.
  using _subscription = platform.diagnostics.subscribe(() => {});
  const snapshots: (typeof live.snapshot)[] = [];
  using _abort = signal.onAbort(() => {
    snapshots.push(live.snapshot, platform.diagnostics.get().registrations.live);
  });
  try {
    const removal = host.change();
    removal.removeGroup(group);
    await host.apply(await host.plan(removal));
    expect(await attempt).toMatchObject({ code: "PLATFORM_UNAVAILABLE" });
    expect(snapshots[0]?.status).toBe("selected");
    expect(snapshots[1]).toBe(snapshots[0]);
  } finally {
    resume.resolve();
    await attempt;
  }
});

it.each([
  { stage: "load admission", destination: "group" },
  { stage: "loader", destination: "group" },
  { stage: "load admission", destination: "quarantine" },
  { stage: "loader", destination: "quarantine" },
] as const)(
  "withdraws pending $stage when the destination becomes unavailable through $destination",
  async ({ stage, destination }) => {
    const native = definePlugin({
      name: "native",
      setup({ lifetime }) {
        if (destination === "quarantine")
          lifetime.defer(() => {
            throw new Error("release failed");
          });
      },
    });
    const host = createHost();
    const initial = host.change();
    initial.group("delivery");
    initial.install("native", { plugin: native });
    await host.apply(await host.plan(initial));
    await host.start();
    const group = host.group("delivery")!;
    const entered = Promise.withResolvers<CancellationSignal>();
    const resume = Promise.withResolvers<void>();
    const wait = (signal: CancellationSignal) => {
      entered.resolve(signal);
      return resume.promise;
    };
    const module = emptyPlugin("sample");
    const load = vi.fn<Loader<string>>((_reference, signal) =>
      stage === "loader" ? wait(signal).then(() => module) : module,
    );
    const platform = createPlatform({
      id: "loading",
      host,
      group,
      apiVersion: "1.0.0",
      load,
      authorize: ({ operation }, signal) =>
        operation === "load" && stage === "load admission" ? wait(signal) : undefined,
    });
    const target = await select(platform, "sample", "sample");
    const attempt = platform.activate([target]).catch((error: unknown) => error);
    const signal = await entered.promise;
    try {
      const unrelated = host.change();
      unrelated.group("unrelated");
      await host.apply(await host.plan(unrelated));
      expect(signal.aborted).toBe(false);

      let invalidation: unknown;
      if (destination === "group") {
        const removal = host.change();
        removal.removeGroup(group);
        invalidation = await host.apply(await host.plan(removal));
      } else {
        invalidation = await host.stop().catch((error: unknown) => error);
      }
      expect(invalidation).toMatchObject(
        destination === "group"
          ? { stateRevision: host.stateRevision }
          : { code: "HOST_QUARANTINED" },
      );
      const code = "PLATFORM_UNAVAILABLE";
      expect(
        await Promise.race([attempt, setImmediate().then(() => "still loading")]),
      ).toMatchObject({
        code,
      });
      expect(signal.aborted).toBe(true);
      expect(target.snapshot?.status).toBe("failed");
      expect(target.snapshot?.error?.code).toBe(code);
      expect(target.installation).toBeUndefined();
      expect(load).toHaveBeenCalledTimes(stage === "loader" ? 1 : 0);
    } finally {
      resume.resolve();
      await attempt;
      await platform[Symbol.asyncDispose]();
      if (destination === "group") await host.stop();
    }
  },
);
