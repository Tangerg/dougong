import { createHost } from "dougong";
import { expect, it, vi } from "vitest";
import { createPlatform, memoryLoader } from "../src";
import { withDiagnosticsSubscription } from "./fixtures";

it("retires a saved notification when the Host supplies no withdrawal method", () => {
  let notify!: () => void;
  const source = withDiagnosticsSubscription(createHost(), (listener) => {
    notify = listener;
    return {} as Disposable;
  });
  const { proxy, revoke } = Proxy.revocable(source, {});
  expect(() =>
    createPlatform({
      id: "missing-withdrawal",
      host: proxy,
      apiVersion: "1.0.0",
      load: memoryLoader<string>([]),
    }),
  ).toThrow("Host.diagnostics.subscribe() must return a Disposable");
  revoke();
  expect(() => notify()).not.toThrow();
});

it("captures the subscription's withdrawal method at creation", async () => {
  const original = vi.fn<() => void>();
  const replacement = vi.fn<() => void>();
  const subscription = { [Symbol.dispose]: original };
  const platform = createPlatform({
    id: "captured-withdrawal",
    host: withDiagnosticsSubscription(createHost(), () => subscription),
    apiVersion: "1.0.0",
    load: memoryLoader<string>([]),
  });
  subscription[Symbol.dispose] = replacement;
  await platform[Symbol.asyncDispose]();
  expect(original).toHaveBeenCalledOnce();
  expect(replacement).not.toHaveBeenCalled();
});

it("reports a diagnostics subscription that returns a Promise from synchronous disposal", async () => {
  const host = createHost();
  const platform = createPlatform({
    id: "async-withdrawal",
    host: withDiagnosticsSubscription(host, () => ({ [Symbol.dispose]: () => Promise.resolve() })),
    apiVersion: "1.0.0",
    load: memoryLoader<string>([]),
  });
  await expect(platform[Symbol.asyncDispose]()).rejects.toThrow(
    "Symbol.dispose must be synchronous",
  );
  expect(platform.status).toBe("disposed");
});

it.each([false, true])(
  "publishes terminal availability before external withdrawal (failure: %s)",
  async (fails) => {
    const host = createHost();
    const failure = new Error("withdrawal failed after reading final state");
    const observed: Array<{ readonly live: string; readonly projected: string }> = [];
    const source = withDiagnosticsSubscription(host, (listener) => {
      const subscription = host.diagnostics.subscribe(listener);
      return {
        [Symbol.dispose]() {
          observed.push({
            live: platform.status,
            projected: platform.diagnostics.get().status,
          });
          subscription[Symbol.dispose]();
          if (fails) throw failure;
        },
      };
    });
    const platform = createPlatform({
      id: "terminal-observation",
      host: source,
      apiVersion: "1.0.0",
      load: memoryLoader<string>([]),
    });
    const notifications: string[] = [];
    const subscription = platform.diagnostics.subscribe(() => {
      notifications.push(platform.diagnostics.get().status);
    });
    try {
      const outcome = await platform[Symbol.asyncDispose]().then(
        () => ({ status: "fulfilled" as const }),
        (error: unknown) => ({ status: "rejected" as const, error }),
      );
      expect(outcome).toEqual(
        fails ? { status: "rejected", error: failure } : { status: "fulfilled" },
      );
      expect(observed).toEqual([{ live: "disposed", projected: "disposed" }]);
      expect(notifications).toEqual(["disposing", "disposed"]);
    } finally {
      subscription[Symbol.dispose]();
      await host.stop();
    }
  },
);
