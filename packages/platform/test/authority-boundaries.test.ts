import { expect, it, vi } from "vitest";
import { createHost, definePlugin, type AnyPlugin } from "dougong";
import {
  createPlatform,
  defineManifest,
  MemoryLoader,
  PermissionSet,
  type Authorizer,
  type Registration,
} from "../src";
import {
  add,
  deferred,
  emptyPlugin,
  fixture,
  nextTurn,
  select,
  VALUE,
  valuePlugin,
} from "./fixtures";

it.each(["load", "activate"] as const)(
  "fails closed when a JavaScript policy returns a decision value during %s admission",
  async (phase) => {
    const host = createHost();
    const setup = vi.fn<() => void>();
    const plugin = definePlugin({ name: "sample", setup });
    const load = vi.fn<() => { default: typeof plugin }>(() => ({ default: plugin }));
    const platform = createPlatform({
      id: "invalid-policy",
      host,
      apiVersion: "1.0.0",
      loader: { load },
      authorizer: {
        authorize({ operation }) {
          return operation === phase
            ? ((phase === "load" ? false : Promise.resolve(false)) as never)
            : undefined;
        },
      },
    });
    const registration = await select(platform, "sample", "one");
    await host.start();
    try {
      await expect(platform.activate([registration])).rejects.toThrow("Authorizer");
      expect(load).toHaveBeenCalledTimes(phase === "load" ? 0 : 1);
      expect(setup).not.toHaveBeenCalled();
      expect(registration.installation).toBeUndefined();
    } finally {
      await platform[Symbol.asyncDispose]();
      await host.stop();
    }
  },
);

it.each(["preview roots", "preview removals", "activation removals"] as const)(
  "does not expose a mutable RegistrationRecord through caller-owned %s",
  async (path) => {
    const { platform } = fixture();
    const registration = await select(platform, "sample", "one");
    let exposed: unknown;
    const handles = [registration];
    Object.setPrototypeOf(handles, {
      __proto__: Array.prototype,
      map(callback: (value: Registration<string>) => unknown) {
        exposed = callback(registration);
        return [exposed];
      },
    });
    if (path === "preview roots") platform.preview(handles);
    else if (path === "preview removals") platform.preview([], { remove: handles });
    else await platform.activate([], { remove: handles });
    expect(exposed).toBeUndefined();
    await platform[Symbol.asyncDispose]();
  },
);

it("binds the selectable command to the Platform that issued it", async () => {
  const { platform } = fixture();
  const choose = platform.select;
  const artifact = add(platform, "sample", "module");
  expect((await choose([artifact]))[0].selectedArtifact).toBe(artifact);
  await platform[Symbol.asyncDispose]();
});

it("reconciles contradictory committed metadata instead of validating dependencies against a fictional reuse", async () => {
  const { host, platform } = fixture(
    new Map<string, AnyPlugin>([
      ["dependency-module", valuePlugin("dependency", 2)],
      ["root", emptyPlugin("root")],
    ]),
  );
  const dependency = await select(platform, "dependency", "dependency-module", {
    version: "2.0.0",
  });
  const root = await select(platform, "root", "root", { dependencies: { dependency: "^2.0.0" } });
  await host.start();
  await platform.activate([dependency]);
  const change = host.change();
  change.update(dependency.installation!, {
    plugin: valuePlugin("native", 1),
    origin: { ...dependency.activeOrigin!, manifest: { name: dependency.name, version: "1.0.0" } },
  });
  await host.apply(await host.plan(change));
  expect(dependency.activeOrigin?.manifest.version).toBe("1.0.0");
  expect(platform.preview([root]).selections[0]?.action).toBe("update");
  await platform.activate([root]);
  expect(dependency.activeOrigin?.manifest.version).toBe("2.0.0");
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
  const origin = sample.activeOrigin!;
  change.update(sample.installation!, {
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

it("rejects a quarantined destination before requesting admission or evaluating a module", async () => {
  const host = createHost({
    installations: [
      {
        id: "x",
        plugin: definePlugin({
          name: "x",
          setup({ lifetime }) {
            lifetime.defer(() => {
              throw new Error("unreleased");
            });
          },
        }),
      },
    ],
  });
  const authorize = vi.fn<() => void>();
  const load = vi.fn<() => unknown>(() => ({ default: emptyPlugin("sample") }));
  const platform = createPlatform({
    id: "destination",
    host,
    apiVersion: "1.0.0",
    loader: { load },
    authorizer: { authorize },
  });
  const registration = await select(platform, "sample", "one");
  await host.start();
  await expect(host.stop()).rejects.toMatchObject({ code: "HOST_QUARANTINED" });
  await expect(platform.activate([registration])).rejects.toMatchObject({
    code: "PLATFORM_UNAVAILABLE",
  });
  expect(authorize).not.toHaveBeenCalled();
  expect(load).not.toHaveBeenCalled();
  await platform.remove(registration);
  expect(platform.registrations()).toEqual([]);
  await platform[Symbol.asyncDispose]();
});

it("rechecks the destination Group after asynchronous admission and before executing the loader", async () => {
  const host = createHost({ groups: [{ id: "delivery" }] });
  const group = host.group("delivery")!;
  const entered = deferred();
  const resume = deferred();
  const load = vi.fn<() => unknown>(() => ({ default: emptyPlugin("sample") }));
  const platform = createPlatform({
    id: "destination",
    host,
    group,
    apiVersion: "1.0.0",
    loader: { load },
    authorizer: {
      async authorize() {
        entered.resolve();
        await resume.promise;
      },
    },
  });
  const registration = await select(platform, "sample", "one");
  const attempt = platform.activate([registration]).catch((error: unknown) => error);
  await entered.promise;
  const change = host.change();
  change.removeGroup(group);
  await host.apply(await host.plan(change));
  resume.resolve();
  expect(await attempt).toMatchObject({ code: "PLATFORM_UNAVAILABLE" });
  expect(load).not.toHaveBeenCalled();
  await platform[Symbol.asyncDispose]();
});

it("does not publish caller cancellation as a selected artifact failure or erase a prior real failure", async () => {
  const entered = deferred();
  const resume = deferred();
  let first = true;
  const platform = createPlatform({
    id: "retry",
    host: createHost(),
    apiVersion: "1.0.0",
    loader: {
      async load() {
        if (first) {
          first = false;
          throw new Error("invalid module");
        }
        entered.resolve();
        await resume.promise;
        return { default: emptyPlugin("sample") };
      },
    },
  });
  const registration = await select(platform, "sample", "one");
  await expect(platform.activate([registration])).rejects.toMatchObject({
    code: "MODULE_LOAD_FAILED",
  });
  const original = registration.error;
  const controller = new AbortController();
  const attempt = platform
    .activate([registration], { signal: controller.signal })
    .catch((error: unknown) => error);
  await entered.promise;
  controller.abort("caller retired");
  expect(await attempt).toBe("caller retired");
  expect(registration.error).toBe(original);
  expect(registration.status).toBe("failed");
  resume.resolve();
  await platform.activate([registration]);
  expect(registration.error).toBeUndefined();
  await platform[Symbol.asyncDispose]();
});

it("cannot hide a denied permission by replacing the request array's filter", () => {
  const permissions = ["admin"];
  Object.setPrototypeOf(permissions, { __proto__: Array.prototype, filter: () => [] });
  const manifest = { ...defineManifest({ name: "policy", version: "1.0.0" }), permissions };
  expect(() =>
    new PermissionSet().authorize(
      { artifact: { revision: "r", manifest }, operation: "activate" },
      new AbortController().signal,
    ),
  ).toThrow(expect.objectContaining({ code: "PERMISSION_DENIED", denied: ["admin"] }));
});

it("consumes the input module and permission tables using exactly one iterator lookup", () => {
  const signal = new AbortController().signal;
  let grantReads = 0;
  const permissions = new PermissionSet({
    get [Symbol.iterator]() {
      if (++grantReads > 1) throw new Error("permission iterator changed");
      return function* () {
        yield "read";
      };
    },
  });
  permissions.authorize(
    {
      artifact: {
        revision: "r",
        manifest: defineManifest({ name: "policy", version: "1.0.0", permissions: ["read"] }),
      },
      operation: "load",
    },
    signal,
  );
  let tableReads = 0;
  const table = new Map([["reference", "module"]]);
  Object.defineProperty(table, Symbol.iterator, {
    get() {
      if (++tableReads > 1) throw new Error("module iterator changed");
      return Map.prototype[Symbol.iterator];
    },
  });
  expect(new MemoryLoader(table).load("reference", signal)).toBe("module");
});

it.each(["validation", "admission"] as const)(
  "aborting non-cooperative final %s releases the Platform before handing anything to Core",
  async (phase) => {
    const entered = deferred();
    const release = deferred();
    const pause = () => {
      entered.resolve();
      return release.promise;
    };
    const plugin = definePlugin({
      name: "pending",
      configuration: {
        "~standard": {
          version: 1,
          vendor: "test",
          async validate(value) {
            if (phase === "validation") await pause();
            return { value };
          },
        },
      },
      setup() {},
    });
    const host = createHost();
    const platform = createPlatform({
      id: "preparation",
      host,
      apiVersion: "1.0.0",
      loader: {
        load: (reference: string) => ({
          default: reference === "pending" ? plugin : emptyPlugin(reference),
        }),
      },
      authorizer: {
        authorize({ artifact, operation }) {
          if (
            phase === "admission" &&
            operation === "activate" &&
            artifact.manifest.name === "pending"
          )
            return pause();
          return undefined;
        },
      },
    });
    const pending = await select(platform, "pending", "pending");
    const controller = new AbortController();
    const attempt = platform
      .activate([pending], { signal: controller.signal })
      .catch((error: unknown) => error);
    await entered.promise;
    controller.abort("withdrawn");
    try {
      expect(await Promise.race([attempt, nextTurn().then(() => "stuck")])).toBe("withdrawn");
      const independent = await select(platform, "independent", "independent");
      await platform.activate([independent]);
      expect(pending.status).toBe("selected");
      expect(pending.error).toBeUndefined();
      expect(independent.status).toBe("installed");
    } finally {
      release.reject(new Error("late preparation failed"));
      await attempt;
      await nextTurn();
      expect(host.installation(pending.id)).toBeUndefined();
      await platform[Symbol.asyncDispose]();
    }
  },
);

it("retiring the last waiter blocks late module evaluation even if admission replaces its signal properties", async () => {
  const started = deferred();
  const resume = deferred();
  const load = vi.fn<() => unknown>(() => ({ default: emptyPlugin("sample") }));
  let first = true;
  const platform = createPlatform({
    id: "retired-load",
    host: createHost(),
    apiVersion: "1.0.0",
    loader: { load },
    authorizer: {
      async authorize({ operation }, signal) {
        if (operation === "load" && first) {
          first = false;
          Object.defineProperties(signal, {
            aborted: { value: false },
            throwIfAborted: { value: () => undefined },
          });
          started.resolve();
          await resume.promise;
        }
      },
    },
  });
  const registration = await select(platform, "sample", "sample");
  const controller = new AbortController();
  const attempt = platform
    .activate([registration], { signal: controller.signal })
    .catch((error: unknown) => error);
  await started.promise;
  controller.abort("retired");
  expect(await attempt).toBe("retired");
  // Reuse requires a live preparation. The obsolete one must neither hold this request nor enter the Loader.
  const retry = platform.activate([registration]);
  try {
    expect(
      await Promise.race([retry.then(() => "installed"), nextTurn().then(() => "blocked")]),
    ).toBe("installed");
    expect(load).toHaveBeenCalledTimes(1);
  } finally {
    resume.resolve();
    await retry;
    await nextTurn();
    await platform[Symbol.asyncDispose]();
  }
  expect(load).toHaveBeenCalledTimes(1);
});

it("uses the adapter receivers and supplies the Artifact descriptor in both admission phases", async () => {
  const platformOptions = {
    loader: {
      load: vi.fn<(name: string) => unknown>(function (this: unknown, name) {
        expect(this).toBe(platformOptions.loader);
        return { default: emptyPlugin(name) };
      }),
    },
    authorizer: {
      authorize: vi.fn<Authorizer["authorize"]>(function (this: unknown) {
        expect(this).toBe(platformOptions.authorizer);
      }),
    },
  };
  for (const method of [platformOptions.loader.load, platformOptions.authorizer.authorize]) {
    Object.defineProperty(method, "bind", {
      get() {
        throw new Error("adapter binding is not part of the protocol");
      },
    });
  }
  const platform = createPlatform({
    id: "adapters",
    host: createHost(),
    apiVersion: "1.0.0",
    ...platformOptions,
  });
  const record = await select(platform, "sample", "sample");
  await platform.activate([record]);
  const requests = platformOptions.authorizer.authorize.mock.calls.map(([request]) => request);
  expect(requests).toEqual([
    {
      artifact: expect.objectContaining({ revision: record.selectedArtifact.revision }),
      operation: "load",
    },
    {
      artifact: expect.objectContaining({ revision: record.selectedArtifact.revision }),
      operation: "activate",
    },
  ]);
  for (const request of requests) {
    expect(Object.isFrozen(request)).toBe(true);
    expect(request.artifact).not.toHaveProperty("reference");
  }
  expect(platformOptions.loader.load).toHaveBeenCalledOnce();
  await platform[Symbol.asyncDispose]();
});

it("keeps the admitted adapter methods for loading and final authorization", async () => {
  const refusal = new Error("Refused final admission");
  const replacementAuthorize = vi.fn<Authorizer["authorize"]>();
  const authorize = vi.fn<Authorizer["authorize"]>(({ operation }) => {
    if (operation === "activate") throw refusal;
    authorizer.authorize = replacementAuthorize;
  });
  const authorizer = { authorize };
  const loadModule = (name: string) => ({ default: emptyPlugin(name) });
  const load = vi.fn<typeof loadModule>(loadModule);
  const replacementLoad = vi.fn<typeof loadModule>(loadModule);
  const loader = { load };
  const host = createHost();
  const platform = createPlatform({
    id: "adapters",
    host,
    apiVersion: "1.0.0",
    loader,
    authorizer,
  });
  const registration = await select(platform, "sample", "sample");
  loader.load = replacementLoad;

  try {
    await expect(platform.activate([registration])).rejects.toBe(refusal);
    expect(authorize.mock.calls.map(([request]) => request.operation)).toEqual([
      "load",
      "activate",
    ]);
    expect(load).toHaveBeenCalledOnce();
    expect(replacementAuthorize).not.toHaveBeenCalled();
    expect(replacementLoad).not.toHaveBeenCalled();
    expect(registration.installation).toBeUndefined();
  } finally {
    await platform[Symbol.asyncDispose]();
  }
});
