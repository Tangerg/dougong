import { createHost, type Host } from "dougong";
import { expect, it, vi } from "vitest";
import { createPlatform } from "../src";
import { emptyPlugin, select, withDiagnosticsSubscription } from "./fixtures";

it.each(["load", "activate"] as const)(
  "preserves a %s adapter failure and holds one Host subscription through disposal",
  async (phase) => {
    const host = createHost();
    const controller = new AbortController();
    const primary = new Error("preparation failed");
    const subscribe = vi.fn<Host["diagnostics"]["subscribe"]>((listener) => {
      const subscription = host.diagnostics.subscribe(listener);
      return {
        [Symbol.dispose]() {
          subscription[Symbol.dispose]();
          controller.abort();
        },
      };
    });
    const platform = createPlatform({
      id: "activation-errors",
      host: withDiagnosticsSubscription(host, subscribe),
      apiVersion: "1.0.0",
      load() {
        if (phase === "load") throw primary;
        return emptyPlugin("sample");
      },
      authorize({ operation }) {
        if (phase === "activate" && operation === "activate") throw primary;
      },
    });
    const registration = await select(platform, "sample", "one");
    try {
      const rejection: unknown = await platform
        .activate([registration], {
          signal: controller.signal,
        })
        .catch((error: unknown) => error);
      expect(phase === "load" ? (rejection as Error).cause : rejection).toBe(primary);
      expect(registration.snapshot?.status).toBe("failed");
      expect(host.installation(registration.id)).toBeUndefined();
      expect(subscribe).toHaveBeenCalledOnce();
      expect(controller.signal.aborted).toBe(false);
    } finally {
      await platform[Symbol.asyncDispose]();
      await host.stop();
    }
    expect(controller.signal.aborted).toBe(true);
  },
);

it.each([false, true])(
  "preserves Core preflight cancellation after handoff (previous failure: %s)",
  async (previousFailure) => {
    const host = createHost();
    const controller = new AbortController();
    const cancellation = new Error("cancelled before Core admission");
    const primary = new Error("previous module load failed");
    const apply: Host["apply"] = (plan, signal) => {
      controller.abort(cancellation);
      return host.apply(plan, signal);
    };
    const forwardedHost = new Proxy({} as Host, {
      get(_target, property) {
        return property === "apply" ? apply : Reflect.get(host, property, host);
      },
    });
    let rejectLoad = previousFailure;
    const platform = createPlatform({
      id: "preflight-cancellation",
      host: forwardedHost,
      apiVersion: "1.0.0",
      load() {
        if (rejectLoad) {
          rejectLoad = false;
          throw primary;
        }
        return emptyPlugin("sample");
      },
    });
    const registration = await select(platform, "sample", "one");
    await host.start();
    const revision = host.stateRevision;
    try {
      if (previousFailure) await platform.activate([registration]).catch((error: unknown) => error);
      const previous = registration.snapshot?.error;
      expect(Boolean(previous)).toBe(previousFailure);
      await expect(platform.activate([registration], { signal: controller.signal })).rejects.toBe(
        cancellation,
      );
      expect(registration.snapshot?.error).toBe(previous);
      expect(registration.snapshot?.status).toBe(previousFailure ? "failed" : "selected");
      expect(host.stateRevision).toBe(revision);
      expect(host.installation(registration.id)).toBeUndefined();
    } finally {
      await platform[Symbol.asyncDispose]();
      await host.stop();
    }
  },
);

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
