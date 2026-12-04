import { setImmediate } from "node:timers/promises";
import { createHost, definePlugin, type Host } from "dougong";
import { expect, it, vi } from "vitest";
import { createPlatform, memoryLoader } from "../src";
import { add, emptyPlugin, fixture, select } from "./fixtures";

function withDiagnosticVersion(host: Host, version: Host["diagnostics"]["version"]): Host {
  const diagnostics = { ...host.diagnostics, version };
  return new Proxy(host, {
    get(target, property, receiver) {
      return property === "diagnostics" ? diagnostics : Reflect.get(target, property, receiver);
    },
  });
}

it("projects selection changes and keeps earlier snapshots of the bound installation", async () => {
  const { host, platform } = fixture([["sample", emptyPlugin("sample")]]);
  try {
    const registration = await select(platform, "sample", "sample");
    await platform.activate([registration]);
    const snapshot = () => platform.diagnostics.get().registrations.sample!;
    const installed = registration.selectedArtifact;
    const original = snapshot();
    expect(registration.snapshot).toBe(original);
    const origin = original.activeOrigin;
    await platform.select([add(platform, "sample", "sample", "2.0.0")]);
    expect(snapshot()).toMatchObject({ status: "selected", activeOrigin: origin });
    await host.start();
    expect(snapshot().execution).toBe("running");
    await platform.select([installed]);
    expect(snapshot()).toMatchObject({
      status: "installed",
      execution: "running",
      activeOrigin: origin,
    });
    expect(registration.snapshot).toBe(snapshot());
    await platform.activate([], { remove: [registration] });
    expect(registration.snapshot).toBeUndefined();
    expect(platform.diagnostics.get().registrations.sample).toBeUndefined();
    expect(original).toMatchObject({
      status: "installed",
      execution: "stopped",
      activeOrigin: origin,
    });
  } finally {
    await platform[Symbol.asyncDispose]();
    await host.stop();
  }
});

it("keeps a committed selection independent of a failed diagnostic read", async () => {
  const report = vi.fn<(error: unknown) => void>();
  const host = createHost({ onError: report });
  const failure = new Error("Host diagnostic projection is unavailable");
  let unreadable = false;
  const source = withDiagnosticVersion(host, () => {
    if (unreadable) throw failure;
    return host.diagnostics.version();
  });
  const platform = createPlatform({
    id: "selection-diagnostic-isolation",
    host: source,
    apiVersion: "1.0.0",
    load: memoryLoader<string>([]),
  });
  const artifact = add(platform, "sample", "sample");
  const subscription = platform.diagnostics.subscribe(() => undefined);
  try {
    unreadable = true;
    const [registration] = await platform.select([artifact]);

    expect(registration.selectedArtifact).toBe(artifact);
    expect(registration.snapshot?.status).toBe("selected");
    expect(report).toHaveBeenCalledWith(failure);
    expect(() => platform.diagnostics.get()).toThrow(failure);

    unreadable = false;
    expect(platform.diagnostics.get().registrations.sample).toMatchObject({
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
  const source = withDiagnosticVersion(host, () => {
    if (unreadable) throw failure;
    return host.diagnostics.version();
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
    load: memoryLoader([["sample", plugin]]),
  });
  const registration = await select(platform, "sample", "sample");
  await host.start();
  const subscription = platform.diagnostics.subscribe(() => undefined);
  try {
    const result = await platform.activate([registration]);

    expect(result?.stateRevision).toBe(host.stateRevision);
    expect(host.installation(registration.id)).toBe(registration.installation);
    expect(registration.snapshot?.status).toBe("installed");
    expect(registration.snapshot?.error).toBeUndefined();
    expect(report).toHaveBeenCalledWith(failure);
    expect(() => platform.diagnostics.get()).toThrow(failure);

    unreadable = false;
    expect(platform.diagnostics.get().registrations.sample?.status).toBe("installed");
  } finally {
    unreadable = false;
    subscription[Symbol.dispose]();
    await platform[Symbol.asyncDispose]();
    await host.stop();
  }
});

it("cancels admitted loading and completes disposal while a diagnostic reader is failing", async () => {
  const report = vi.fn<(error: unknown) => void>();
  const host = createHost({ onError: report });
  const failure = new Error("Host diagnostics failed before cancellation");
  let unreadable = false;
  const source = withDiagnosticVersion(host, () => {
    if (unreadable) throw failure;
    return host.diagnostics.version();
  });
  const entered = Promise.withResolvers<void>();
  const loading = Promise.withResolvers<ReturnType<typeof emptyPlugin>>();
  const platform = createPlatform({
    id: "disposal-diagnostic-isolation",
    host: source,
    apiVersion: "1.0.0",
    load() {
      entered.resolve();
      return loading.promise;
    },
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
      Promise.race([disposal.then(() => "disposed"), setImmediate().then(() => "pending")]),
    ).resolves.toBe("disposed");
    expect(await activation).toMatchObject({ name: "AbortError" });
    expect(platform.status).toBe("disposed");
    expect(platform.registrations()).toEqual([]);
    expect(platform.diagnostics.get().status).toBe("disposed");
    expect(report).toHaveBeenCalledWith(failure);
  } finally {
    unreadable = false;
    const cleanup = platform[Symbol.asyncDispose]();
    loading.resolve(emptyPlugin("sample"));
    await activation;
    subscription[Symbol.dispose]();
    await cleanup;
    await host.stop();
  }
});

it("reads Registration state inside an earlier Host listener without materializing Host diagnostics", async () => {
  const host = createHost();
  const get = vi.fn<Host["diagnostics"]["get"]>(() => {
    throw new Error("whole Host snapshot requested");
  });
  const diagnostics = { ...host.diagnostics, get };
  const source = new Proxy(host, {
    get(target, property, receiver) {
      return property === "diagnostics" ? diagnostics : Reflect.get(target, property, receiver);
    },
  });
  const observed: string[] = [];
  using _subscription = host.diagnostics.subscribe(() => {
    const execution = platform.diagnostics.get().registrations.sample?.execution;
    if (execution) observed.push(execution);
  });
  await using platform = createPlatform({
    id: "registration-reader",
    apiVersion: "1.0.0",
    host: source,
    load: memoryLoader([["sample", emptyPlugin("sample")]]),
  });
  const registration = await select(platform, "sample", "sample");
  await platform.activate([registration]);
  await host.start();
  expect(observed).toContain("changing");
  expect(observed.at(-1)).toBe("running");
  const snapshot = platform.diagnostics.get();
  expect(snapshot.registrations.sample).toBe(registration.snapshot);
  expect(platform.diagnostics.get()).toBe(snapshot);
  await host.stop();
  expect(get).not.toHaveBeenCalled();
});
