import { createHost, definePlugin, type Host, type HostSnapshot } from "dougong";
import { expect, it, vi } from "vitest";
import { createPlatform, MemoryLoader } from "../src";
import { add, deferred, emptyPlugin, nextTurn, select } from "./fixtures";

function withDiagnosticReader(host: Host, read: Host["diagnostics"]["get"]): Host {
  const diagnostics = { get: read, subscribe: host.diagnostics.subscribe };
  return new Proxy(host, {
    get(target, property, receiver) {
      return property === "diagnostics" ? diagnostics : Reflect.get(target, property, receiver);
    },
  });
}

it("shares one installation lookup across selections against the same Core snapshot", async () => {
  const host = createHost();
  let observed: HostSnapshot | undefined;
  const platform = createPlatform({
    id: "selection-projection",
    host: withDiagnosticReader(host, () => observed ?? host.diagnostics.get()),
    apiVersion: "1.0.0",
    loader: new MemoryLoader(new Map([["sample", { default: emptyPlugin("sample") }]])),
  });
  try {
    const registration = await select(platform, "sample", "sample");
    await platform.activate([registration]);
    const installed = registration.selectedArtifact;
    const candidate = add(platform, "sample", "sample", "2.0.0");
    const committed = host.diagnostics.get();
    let scans = 0;
    observed = {
      ...committed,
      get installations() {
        scans++;
        return committed.installations;
      },
    };
    const snapshot = () => platform.diagnostics.get().registrations.get("sample");
    expect(snapshot()?.status).toBe("installed");
    await platform.select([candidate]);
    expect(snapshot()?.status).toBe("selected");
    await platform.select([installed]);
    expect(snapshot()?.status).toBe("installed");
    expect(scans).toBe(1);

    observed = undefined;
    await host.start();
    expect(snapshot()?.execution).toBe("running");
  } finally {
    observed = undefined;
    await platform[Symbol.asyncDispose]();
    await host.stop();
  }
});

it("keeps a committed selection independent of a failed diagnostic read", async () => {
  const host = createHost();
  const failure = new Error("Host diagnostic projection is unavailable");
  let unreadable = false;
  const source = withDiagnosticReader(host, () => {
    if (unreadable) throw failure;
    return host.diagnostics.get();
  });
  const report = vi.fn<(error: unknown) => void>();
  const platform = createPlatform({
    id: "selection-diagnostic-isolation",
    host: source,
    apiVersion: "1.0.0",
    loader: new MemoryLoader(new Map<string, unknown>()),
    logger: { debug() {}, info() {}, warn() {}, error: report },
  });
  const artifact = add(platform, "sample", "sample");
  const subscription = platform.diagnostics.subscribe(() => undefined);
  try {
    unreadable = true;
    const [registration] = await platform.select([artifact]);

    expect(registration.selectedArtifact).toBe(artifact);
    expect(registration.status).toBe("selected");
    expect(report).toHaveBeenCalledWith(failure);
    expect(() => platform.diagnostics.get()).toThrow(failure);

    unreadable = false;
    expect(platform.diagnostics.get().registrations.get("sample")).toMatchObject({
      status: "selected",
      selectionRevision: 1,
    });
  } finally {
    unreadable = false;
    subscription[Symbol.dispose]();
    await platform[Symbol.asyncDispose]();
    await host.stop();
  }
});

it("preserves Core's activation outcome when diagnostics fail after setup", async () => {
  const report = vi.fn<(error: unknown) => void>();
  const host = createHost({ onError: report });
  const failure = new Error("Host diagnostics failed during commit");
  let unreadable = false;
  const source = withDiagnosticReader(host, () => {
    if (unreadable) throw failure;
    return host.diagnostics.get();
  });
  const plugin = definePlugin({
    name: "sample",
    setup() {
      unreadable = true;
    },
  });
  const platform = createPlatform({
    id: "activation-diagnostic-isolation",
    host: source,
    apiVersion: "1.0.0",
    loader: new MemoryLoader(new Map([["sample", { default: plugin }]])),
    logger: { debug() {}, info() {}, warn() {}, error: report },
  });
  const registration = await select(platform, "sample", "sample");
  await host.start();
  const subscription = platform.diagnostics.subscribe(() => undefined);
  try {
    const result = await platform.activate([registration]);

    expect(result?.stateRevision).toBe(host.stateRevision);
    expect(host.installation(registration.id)).toBe(registration.installation);
    expect(registration.status).toBe("installed");
    expect(registration.error).toBeUndefined();
    expect(report).toHaveBeenCalledWith(failure);
    expect(() => platform.diagnostics.get()).toThrow(failure);

    unreadable = false;
    expect(platform.diagnostics.get().registrations.get("sample")?.status).toBe("installed");
  } finally {
    unreadable = false;
    subscription[Symbol.dispose]();
    await platform[Symbol.asyncDispose]();
    await host.stop();
  }
});

it("cancels admitted loading and completes disposal while a diagnostic reader is failing", async () => {
  const host = createHost();
  const failure = new Error("Host diagnostics failed before cancellation");
  let unreadable = false;
  const source = withDiagnosticReader(host, () => {
    if (unreadable) throw failure;
    return host.diagnostics.get();
  });
  const report = vi.fn<(error: unknown) => void>();
  const entered = deferred();
  const loading = deferred<{ default: ReturnType<typeof emptyPlugin> }>();
  const platform = createPlatform({
    id: "disposal-diagnostic-isolation",
    host: source,
    apiVersion: "1.0.0",
    loader: {
      load() {
        entered.resolve();
        return loading.promise;
      },
    },
    logger: { debug() {}, info() {}, warn() {}, error: report },
  });
  const registration = await select(platform, "sample", "sample");
  await host.start();
  const activation = platform.activate([registration]).then(
    () => "fulfilled" as const,
    (error: unknown) => error,
  );
  await entered.promise;
  const subscription = platform.diagnostics.subscribe(() => undefined);
  try {
    unreadable = true;
    const disposal = Promise.resolve().then(() => platform[Symbol.asyncDispose]());

    await expect(
      Promise.race([disposal.then(() => "disposed"), nextTurn().then(() => "pending")]),
    ).resolves.toBe("disposed");
    expect(await activation).toMatchObject({ name: "AbortError" });
    expect(platform.status).toBe("disposed");
    expect(platform.registrations()).toEqual([]);
    expect(platform.diagnostics.get().status).toBe("disposed");
    expect(report).toHaveBeenCalledWith(failure);
  } finally {
    unreadable = false;
    const cleanup = platform[Symbol.asyncDispose]();
    loading.resolve({ default: emptyPlugin("sample") });
    await activation;
    subscription[Symbol.dispose]();
    await cleanup;
    await host.stop();
  }
});
