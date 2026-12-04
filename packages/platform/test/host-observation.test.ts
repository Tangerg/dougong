import { createHost, definePlugin } from "dougong";
import { expect, it, vi } from "vitest";
import { createPlatform, memoryLoader } from "../src";
import { select, withDiagnosticsSubscription } from "./fixtures";

it("commits and removes Installations through the Host attached at construction", async () => {
  await using first = createHost();
  await using second = createHost();
  const adapter = {
    change: first.change,
    plan: first.plan,
    apply: first.apply,
    group: first.group,
    reportError: first.reportError,
    diagnostics: first.diagnostics,
    get status() {
      return first.status;
    },
    get stateRevision() {
      return first.stateRevision;
    },
  };
  const plugin = definePlugin({ name: "attached", setup() {} });
  await using platform = createPlatform({
    id: "command-binding",
    host: adapter,
    apiVersion: "1.0.0",
    load: memoryLoader([["entry", plugin]]),
  });
  const registration = await select(platform, "attached", "entry");
  Object.assign(adapter, { change: second.change, plan: second.plan, apply: second.apply });
  await platform.activate([registration]);
  expect(registration.snapshot?.status).toBe("installed");
  expect(first.installation(registration.id)).toBe(registration.installation);
  expect(second.installation(registration.id)).toBeUndefined();
  await platform[Symbol.asyncDispose]();
  expect(first.installation(registration.id)).toBeUndefined();
  expect(second.stateRevision).toBe(0);
});

it("reads revisions from the same diagnostic source that delivers notifications", async () => {
  await using host = createHost();
  const original = host.diagnostics;
  let previous = 0;
  const replacement = { ...original, version: () => previous };
  let source = original;
  let lookups = 0;
  const wrapped = new Proxy(host, {
    get(target, key, receiver) {
      if (key !== "diagnostics") return Reflect.get(target, key, receiver);
      lookups++;
      return source;
    },
  });
  const plugin = definePlugin({ name: "sample", setup() {} });
  await using platform = createPlatform({
    id: "consistent-observation",
    host: wrapped,
    apiVersion: "1.0.0",
    load: memoryLoader([["entry", plugin]]),
  });
  const registration = await select(platform, "sample", "entry");
  await platform.activate([registration]);
  const execution = () => platform.diagnostics.get().registrations.sample?.execution;
  expect(execution()).toBe("stopped");
  previous = original.version();
  source = replacement;
  const seen: Array<ReturnType<typeof execution>> = [];
  using _subscription = platform.diagnostics.subscribe(() => seen.push(execution()));
  await host.start();
  expect(execution()).toBe("running");
  expect(seen).toContain("running");
  expect(lookups).toBe(1);
});

it("requires a revision clock and subscription at attachment", async () => {
  await using host = createHost();
  const wrapped = new Proxy(host, {
    get(target, key, receiver) {
      return key === "diagnostics" ? {} : Reflect.get(target, key, receiver);
    },
  });
  expect(() =>
    createPlatform({
      id: "missing-clock",
      host: wrapped,
      apiVersion: "1.0.0",
      load: memoryLoader([]),
    }),
  ).toThrow("Platform host diagnostics must implement version and subscribe");
});

it("rechecks the same Host revision after a placement read fails", async () => {
  await using host = createHost();
  let revision = 0;
  const diagnostics = { ...host.diagnostics, version: () => revision };
  const readStatus = vi
    .fn<() => typeof host.status>()
    .mockImplementationOnce(() => {
      throw new Error("placement unavailable");
    })
    .mockImplementation(() => host.status);
  const wrapped = new Proxy(host, {
    get(target, key, receiver) {
      if (key === "diagnostics") return diagnostics;
      if (key === "status") return readStatus();
      return Reflect.get(target, key, receiver);
    },
  });
  await using platform = createPlatform({
    id: "retry-inspection",
    host: wrapped,
    apiVersion: "1.0.0",
    load: memoryLoader([]),
  });
  revision++;
  expect(() => platform.diagnostics.get()).toThrow("placement unavailable");
  expect(platform.diagnostics.get().status).toBe("active");
  expect(readStatus).toHaveBeenCalledTimes(2);
});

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
