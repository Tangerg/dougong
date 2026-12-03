import { createHost } from "dougong";
import { expect, it } from "vitest";
import { createPlatform, MemoryLoader } from "../src";
import { withDiagnosticsSubscription } from "./fixtures";

it("reports a diagnostics subscription that returns a Promise from synchronous disposal", async () => {
  const host = createHost();
  const platform = createPlatform({
    id: "async-withdrawal",
    host: withDiagnosticsSubscription(host, () => ({ [Symbol.dispose]: () => Promise.resolve() })),
    apiVersion: "1.0.0",
    loader: new MemoryLoader<string>([]),
  });
  await expect(platform[Symbol.asyncDispose]()).rejects.toThrow(
    "Host diagnostics withdrawal must be synchronous",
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
      loader: new MemoryLoader<string>([]),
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
