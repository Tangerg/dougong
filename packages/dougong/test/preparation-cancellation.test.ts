import { afterMilliseconds } from "../../../shared/test-support/deadline";
import { whenQuarantineRetains } from "../../../shared/test-support/quarantine";
import type { CancellationSignal, LifetimeContext } from "../src/index";
import { setImmediate } from "node:timers/promises";
import { afterEach, expect, it, vi } from "vitest";
import { createCancellation, createHost, definePlugin, isRestoredCancellation } from "../src";
import { service } from "dougong/contracts";
import { stagePlugin } from "../../../shared/test-support/plugins";

afterEach(() => vi.useRealTimers());

it.each(["start", "change"] as const)(
  "does not enter another setup after a peer synchronously cancels %s",
  async (operation) => {
    await using host = createHost();
    if (operation === "change") await host.start();
    using caller = createCancellation();
    const reason = new Error("caller withdrew");
    const opened: string[] = [];
    const released: string[] = [];
    const change = host.change();
    for (const name of ["first", "second"]) {
      stagePlugin(change, {
        name,
        setup({ lifetime }) {
          opened.push(name);
          lifetime.defer(() => released.push(name));
          if (name === "first") caller.abort(reason);
        },
      });
    }
    const plan = await host.plan(change);
    if (operation === "start") await host.apply(plan);
    const execution =
      operation === "start" ? host.start(caller.signal) : host.apply(plan, caller.signal);
    const failure = await execution.catch((error: unknown) => error);
    expect(opened).toEqual(["first"]);
    expect(released).toEqual(opened);
    expect(isRestoredCancellation(caller.signal, failure)).toBe(true);
    expect(host.status).toBe(operation === "start" ? "stopped" : "running");
  },
);

it("closes the entire preparation layer before a listener can start work or cancel a peer's child", async () => {
  await using host = createHost();
  const failure = new Error("setup failed");
  const ready = Promise.withResolvers<LifetimeContext>();
  const observed: unknown[] = [];
  let lateWork: Promise<unknown> | undefined;
  let closing: Promise<void> | undefined;
  const change = host.change();
  stagePlugin(change, {
    name: "failing",
    async setup({ lifetime }) {
      const peer = await ready.promise;
      const child = peer.child("operation");
      const signal = child.signal;
      const unread = child.child("unobserved");
      lifetime.signal.onAbort(() => {
        observed.push(peer.signal.reason, signal.reason, unread.signal.reason);
        lateWork = peer.run(() => "started").catch((error: unknown) => error);
        closing = child[Symbol.asyncDispose]();
        observed.push(signal.reason);
      });
      throw failure;
    },
  });
  stagePlugin(change, {
    name: "peer",
    setup({ lifetime }) {
      ready.resolve(lifetime);
    },
  });
  await host.apply(await host.plan(change));
  await expect(host.start()).rejects.toMatchObject({ cause: failure });
  await closing;
  expect(await lateWork).toMatchObject({ code: "LIFETIME_DISPOSED" });
  expect(observed).toHaveLength(4);
  for (const reason of observed) expect(reason).toBe(failure);
});

it.each([
  [undefined, expect.objectContaining({ name: "AbortError", stack: undefined })],
  [null, null],
] as const)(
  "reports just the original %s rejection when a peer's task is cancelled",
  async (reason, expectedCancellation) => {
    await using host = createHost();
    const failure = Promise.withResolvers<void>();
    const signals: CancellationSignal[] = [];
    const change = host.change();
    stagePlugin(change, {
      name: "failing",
      setup({ lifetime }) {
        signals.push(lifetime.signal);
        return failure.promise;
      },
    });
    stagePlugin(change, {
      name: "peer",
      async setup({ lifetime }) {
        const child = lifetime.child("nested");
        signals.push(lifetime.signal, child.signal);
        await child.spawn(async (signal) => {
          signals.push(signal);
          const aborted = new Promise<void>((resolve) => signal.onAbort(() => resolve()));
          failure.reject(reason);
          await aborted;
          signal.throwIfAborted();
        }).result;
      },
    });
    await host.apply(await host.plan(change));
    await expect(host.start()).rejects.toMatchObject({
      code: "TRANSITION_FAILED",
      cause: reason,
      details: { outcome: "restored" },
    });
    expect(host.status).toBe("stopped");
    expect(signals).toHaveLength(4);
    const cancellation: unknown = signals[0]!.reason;
    expect(cancellation).toEqual(expectedCancellation);
    expect(Object.isFrozen(cancellation)).toBe(true);
    for (const signal of signals) {
      expect(signal.aborted).toBe(true);
      expect(signal.reason).toBe(cancellation);
    }
  },
);

it.each(["start", "change"] as const)(
  "keeps prepared transitive dependencies available during failed %s cleanup",
  async (operation) => {
    const storage = service<() => void>("preparation/storage");
    const flush = service<() => void>("preparation/flush");
    const dependencyCalls: Array<{ readonly owner: string; readonly aborted: boolean }> = [];
    const released: string[] = [];
    const setupFailure = new Error("consumer setup failed");
    const storageProvider = definePlugin({
      name: "storage",
      provides: { storage },
      setup({ lifetime }) {
        const signal = lifetime.signal;
        lifetime.defer(() => {
          released.push("storage");
        });
        return {
          storage() {
            dependencyCalls.push({ owner: "storage", aborted: signal.aborted });
            signal.throwIfAborted();
          },
        };
      },
    });
    const buffer = definePlugin({
      name: "buffer",
      requires: { storage },
      provides: { flush },
      setup({ lifetime, dependencies }) {
        const signal = lifetime.signal;
        lifetime.defer(() => {
          dependencies.storage();
          released.push("buffer");
        });
        return {
          flush() {
            dependencyCalls.push({ owner: "buffer", aborted: signal.aborted });
            signal.throwIfAborted();
            dependencies.storage();
          },
        };
      },
    });
    const createConsumer = (fail: boolean) =>
      definePlugin({
        name: fail ? "failing-consumer" : "consumer",
        requires: { flush },
        setup({ lifetime, dependencies }) {
          lifetime.defer(() => {
            dependencies.flush();
            released.push("consumer");
          });
          if (fail) throw setupFailure;
        },
      });
    const host = createHost();
    const initial = host.change();
    initial.install("storage", { plugin: storageProvider });
    initial.install("buffer", { plugin: buffer });
    initial.install("consumer", { plugin: createConsumer(operation === "start") });
    await host.apply(await host.plan(initial));
    try {
      let failed: Promise<unknown>;
      if (operation === "start") failed = host.start();
      else {
        await host.start();
        const change = host.change();
        change.replace(host.installation("storage")!, { plugin: storageProvider });
        change.replace(host.installation("consumer")!, { plugin: createConsumer(true) });
        failed = host.apply(await host.plan(change));
      }
      await expect(failed).rejects.toMatchObject({
        code: "TRANSITION_FAILED",
        details: { phase: "prepare", outcome: "restored" },
        cause: setupFailure,
      });
      const releaseOrder = ["consumer", "buffer", "storage"];
      expect(released).toEqual(
        operation === "start" ? releaseOrder : [...releaseOrder, ...releaseOrder],
      );
      expect(dependencyCalls).not.toContainEqual(expect.objectContaining({ aborted: true }));
      expect(host.status).toBe(operation === "start" ? "stopped" : "running");
      if (operation === "change") await host.use(flush, (flushBuffer) => flushBuffer());
    } finally {
      if (host.status !== "quarantined") await host.stop();
    }
  },
);

it("releases prepared dependencies when restoration setup also fails", async () => {
  const flush = service<() => void>("preparation/restoration-flush");
  const replacementFailure = new Error("replacement failed");
  const restorationFailure = new Error("restoration failed");
  const released: string[] = [];
  let originalPreparations = 0;
  const provider = definePlugin({
    name: "provider",
    provides: { flush },
    setup({ lifetime }) {
      const signal = lifetime.signal;
      lifetime.defer(() => {
        released.push("provider");
      });
      return { flush: () => signal.throwIfAborted() };
    },
  });
  const original = definePlugin({
    name: "original",
    requires: { flush },
    setup({ lifetime, dependencies }) {
      lifetime.defer(() => {
        dependencies.flush();
        released.push("original");
      });
      if (++originalPreparations > 1) throw restorationFailure;
    },
  });
  const host = createHost();
  const initial = host.change();
  initial.install("provider", { plugin: provider });
  initial.install("consumer", { plugin: original });
  await host.apply(await host.plan(initial));
  await host.start();
  const change = host.change();
  change.replace(host.installation("provider")!, { plugin: provider });
  change.replace(host.installation("consumer")!, {
    plugin: definePlugin({
      name: "replacement",
      requires: { flush },
      setup({ lifetime, dependencies }) {
        lifetime.defer(() => {
          dependencies.flush();
          released.push("replacement");
        });
        throw replacementFailure;
      },
    }),
  });
  await expect(host.apply(await host.plan(change))).rejects.toMatchObject({
    code: "HOST_QUARANTINED",
    details: { phase: "restore", outcome: "quarantined" },
    cause: { errors: [replacementFailure, restorationFailure] },
  });
  expect(originalPreparations).toBe(2);
  expect(released).toEqual([
    "original",
    "provider",
    "replacement",
    "provider",
    "original",
    "provider",
  ]);
  expect(host.diagnostics.get()).toMatchObject({ status: "quarantined", unresolved: [] });
  await expect(host.start()).rejects.toMatchObject({ code: "HOST_QUARANTINED" });
});

it("retains prepared providers after a peer's shutdown deadline until its setup settles", async () => {
  vi.useFakeTimers();
  const shutdownTimeoutMilliseconds = 10;
  const flush = service<() => void>("preparation/deferred-flush");
  const setupFailure = new Error("peer setup failed");
  const peerEntered = Promise.withResolvers<void>();
  const peerCancelled = Promise.withResolvers<void>();
  const finishPeer = Promise.withResolvers<void>();
  const released: string[] = [];
  let providerSignal!: CancellationSignal;
  const report = vi.fn<(error: unknown) => void>();
  const host = createHost({
    shutdownDeadline: afterMilliseconds(shutdownTimeoutMilliseconds),
    onError: report,
  });
  const initial = host.change();
  stagePlugin(initial, {
    name: "provider",
    provides: { flush },
    setup({ lifetime }) {
      providerSignal = lifetime.signal;
      lifetime.defer(() => {
        released.push("provider");
      });
      return { flush: () => providerSignal.throwIfAborted() };
    },
  });
  stagePlugin(initial, {
    name: "failing",
    requires: { flush },
    async setup() {
      await peerEntered.promise;
      throw setupFailure;
    },
  });
  stagePlugin(initial, {
    name: "waiting",
    requires: { flush },
    async setup({ lifetime, dependencies }) {
      lifetime.defer(() => {
        dependencies.flush();
        released.push("waiting");
      });
      lifetime.signal.onAbort(() => peerCancelled.resolve());
      peerEntered.resolve();
      await finishPeer.promise;
    },
  });
  await host.apply(await host.plan(initial));
  const starting = host.start().catch((error: unknown) => error);
  try {
    await peerCancelled.promise;
    expect(providerSignal.aborted).toBe(false);
    expect(released).toEqual([]);
    await vi.advanceTimersByTimeAsync(shutdownTimeoutMilliseconds);
    expect(await starting).toMatchObject({ code: "HOST_QUARANTINED" });
    const revision = host.stateRevision;
    expect(providerSignal.aborted).toBe(false);
    expect(released).toEqual([]);
    expect(host.diagnostics.get().unresolved.map((entry) => entry.installation)).toEqual([
      "provider",
      "waiting",
    ]);

    finishPeer.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(released).toEqual(["waiting", "provider"]);
    expect(providerSignal.aborted).toBe(true);
    expect(host.diagnostics.get()).toMatchObject({
      status: "quarantined",
      stateRevision: revision,
      unresolved: [],
    });
    expect(report).not.toHaveBeenCalled();
    await expect(host.start()).rejects.toMatchObject({ code: "HOST_QUARANTINED" });
  } finally {
    finishPeer.resolve();
    await vi.runAllTimersAsync();
    await starting;
    if (host.status !== "quarantined") await host.stop();
  }
});

it.each([false, true])(
  "distinguishes late setup cancellation from independent failure after quarantine (failure: %s)",
  async (independentFailure) => {
    const cleanupFailure = new Error("early cleanup failed");
    const lateFailure = new Error("independent late setup failure");
    const firstEntered = Promise.withResolvers<void>();
    const laterEntered = Promise.withResolvers<void>();
    const laterCancelled = Promise.withResolvers<void>();
    const finishLater = Promise.withResolvers<void>();
    const report = vi.fn<(error: unknown) => void>();
    let release!: AsyncDisposable;
    const host = createHost({ onError: report });
    const initial = host.change();
    stagePlugin(initial, {
      name: "cleanup-owner",
      setup({ lifetime }) {
        release = lifetime.defer(() => {
          throw cleanupFailure;
        });
      },
    });
    stagePlugin(initial, {
      name: "first-setup",
      setup({ lifetime }) {
        const signal = lifetime.signal;
        firstEntered.resolve();
        return new Promise<void>((_resolve, reject) => {
          signal.onAbort(() => reject(signal.reason));
        });
      },
    });
    stagePlugin(initial, {
      name: "later-setup",
      async setup({ lifetime }) {
        const signal = lifetime.signal;
        laterEntered.resolve();
        const reason = await new Promise<unknown>((resolve) => {
          signal.onAbort(() => resolve(signal.reason));
        });
        laterCancelled.resolve();
        await finishLater.promise;
        throw independentFailure ? lateFailure : reason;
      },
    });
    await host.apply(await host.plan(initial));
    const starting = Promise.allSettled([host.start()]);
    try {
      await Promise.all([firstEntered.promise, laterEntered.promise]);
      const firstReleased = whenQuarantineRetains(host, ["cleanup-owner", "later-setup"]);
      await expect(release[Symbol.asyncDispose]()).rejects.toBe(cleanupFailure);
      await Promise.all([laterCancelled.promise, firstReleased]);
      expect(host.status).toBe("quarantined");
      finishLater.resolve();
      await expect(starting).resolves.toMatchObject([
        { status: "rejected", reason: { code: "HOST_QUARANTINED" } },
      ]);
      await setImmediate();
      expect(report).toHaveBeenCalledWith(expect.objectContaining({ code: "HOST_QUARANTINED" }));
      expect(report).toHaveBeenCalledTimes(independentFailure ? 2 : 1);
      expect(report.mock.calls.some(([error]) => error === lateFailure)).toBe(independentFailure);
    } finally {
      finishLater.resolve();
      await Promise.allSettled([host.stop()]);
      await starting;
    }
  },
);
