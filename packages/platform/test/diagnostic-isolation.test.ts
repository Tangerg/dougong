import { createHost, type Host } from "dougong";
import { expect, it, vi } from "vitest";
import { createPlatform, memoryLoader } from "../src";
import { add, emptyPlugin, fixture, select } from "./fixtures";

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
