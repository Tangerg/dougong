import { setImmediate } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";
import { installPlugin, stagePlugin } from "../../../shared/test-support/plugins";
import { ContributionRegistry } from "../src/contributions/contribution-registry";
import {
  ContributionStore,
  type SnapshotBatchMember,
} from "../src/contributions/contribution-store";
import { isCancellationReason } from "../src/errors/dougong-error";
import { EventHub } from "../src/events/event-hub";
import {
  type ChildLifetime,
  createHost,
  event,
  extensionPoint,
  service,
  type Task,
} from "../src/index";
import { Lifetime, type ReleaseFailure } from "../src/lifetime/lifetime";

const lifetime = (report: (error: unknown) => void = () => undefined) =>
  new Lifetime({ label: "test", report });

describe("structured lifetime", () => {
  it("classifies only canonical cancellation reasons after the signal aborts", () => {
    const controller = new AbortController();
    const reason = new Error("cancelled");
    expect(isCancellationReason(controller.signal, reason)).toBe(false);
    controller.abort(reason);
    expect(isCancellationReason(controller.signal, reason)).toBe(true);
    expect(isCancellationReason(controller.signal, new DOMException("late", "AbortError"))).toBe(
      false,
    );
    expect(isCancellationReason(controller.signal, new Error("late failure"))).toBe(false);
  });

  it("recognizes an SDK AbortError only when its own cause identifies this cancellation", async () => {
    const controller = new AbortController();
    const reason = new Error("cancelled timer");
    const pending = setImmediate(undefined, { signal: controller.signal });
    controller.abort(reason);
    const failure: unknown = await pending.catch((error: unknown) => error);
    expect(failure).toMatchObject({ name: "AbortError", cause: reason });
    expect(isCancellationReason(controller.signal, failure)).toBe(true);

    const unrelated = new Error("independent abort", { cause: new Error("another operation") });
    unrelated.name = "AbortError";
    expect(isCancellationReason(controller.signal, unrelated)).toBe(false);
    expect(
      isCancellationReason(controller.signal, new Error("failed to close", { cause: reason })),
    ).toBe(false);
    expect(isCancellationReason(controller.signal, { name: "AbortError", cause: reason })).toBe(
      false,
    );
    const getCause = vi.fn<() => Error>(() => reason);
    const accessor = Object.defineProperty(new Error(), "cause", { get: getCause });
    accessor.name = "AbortError";
    expect(isCancellationReason(controller.signal, accessor)).toBe(false);
    expect(getCause).not.toHaveBeenCalled();
    class InheritedCause extends Error {
      override name = "AbortError";
    }
    Object.defineProperty(InheritedCause.prototype, "cause", { value: reason });
    expect(isCancellationReason(controller.signal, new InheritedCause())).toBe(false);
  });

  it("reports an unreadable task failure and completes normal Host shutdown", async () => {
    const failure = new Error("background operation failed");
    Object.defineProperty(failure, "name", {
      get() {
        throw new Error("name unavailable");
      },
    });
    let reported: unknown;
    const host = createHost({
      onError: (error) => {
        reported = error;
      },
    });
    let task!: Task<never>;
    await installPlugin(host, {
      name: "worker",
      setup({ lifetime }) {
        task = lifetime.spawn(
          (signal) =>
            new Promise<never>((_, reject) => {
              signal.addEventListener(
                "abort",
                () => {
                  Object.defineProperty(failure, "cause", { value: signal.reason });
                  reject(failure);
                },
                { once: true },
              );
            }),
        );
      },
    });
    await host.start();
    const result = task.result.catch((error: unknown) => error);
    await host.stop();
    expect(await result).toBe(failure);
    expect(reported).toBe(failure);
    expect(host.status).toBe("stopped");
    expect(host.diagnostics.get().unresolved).toEqual([]);
  });

  it("uses actual cancellation to close every scoped operation and reclaim late acquisitions", async () => {
    const owner = new Lifetime({ label: "owner", report() {} });
    const ready = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const release = vi.fn<() => void>();
    const acquired = owner.handle.acquire(async () => {
      ready.resolve();
      await finish.promise;
      return { [Symbol.dispose]: release };
    });
    const events = new EventHub().scope(owner);
    const contributions = new ContributionRegistry(() => undefined).scope(owner, "owner");
    const token = extensionPoint<number>("items");
    const contribution = contributions.add(token, "a", 1);
    await ready.promise;
    owner.cancel(null);
    try {
      expect(() => owner.handle.defer(() => undefined)).toThrow("closed");
      expect(() => events.on(event("test"), () => undefined)).toThrow("closed");
      expect(() => contributions.add(token, "b", 2)).toThrow("closed");
      expect(() => contribution.update(2)).toThrow("closed");
    } finally {
      finish.resolve();
      const outcome = await Promise.allSettled([acquired]);
      await owner.stop();
      expect(outcome).toEqual([{ status: "rejected", reason: null }]);
      expect(release).toHaveBeenCalledOnce();
    }
  });

  it("detaches settled tasks while aborting and awaiting live tasks", async () => {
    const owner = lifetime();
    let completedSignal!: AbortSignal;
    let liveSignal!: AbortSignal;
    let settled = false;
    const started = Promise.withResolvers<void>();
    const completed = owner.spawn((signal) => {
      completedSignal = signal;
    });
    owner.spawn((signal) => {
      liveSignal = signal;
      started.resolve();
      return new Promise<void>((resolve) =>
        signal.addEventListener(
          "abort",
          () => {
            settled = true;
            resolve();
          },
          { once: true },
        ),
      );
    });
    await Promise.all([completed.result, started.promise]);
    await completed[Symbol.asyncDispose]();
    expect(owner.snapshot().tasks).toBe(1);
    await owner.stop();
    expect(completedSignal.aborted).toBe(false);
    expect(liveSignal.aborted).toBe(true);
    expect(settled).toBe(true);
  });

  it("keeps Task disposal pending until non-cancellable work settles", async () => {
    const owner = lifetime();
    const pending = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    const task = owner.spawn(() => {
      started.resolve();
      return pending.promise;
    });
    await started.promise;
    let settled = false;
    const disposing = Promise.resolve(task[Symbol.asyncDispose]()).then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    pending.resolve();
    await disposing;
    expect(settled).toBe(true);
    await owner.stop();
  });

  it("publishes task completion before cancellation can reenter disposal", async () => {
    const owner = lifetime();
    const started = Promise.withResolvers<void>();
    let task!: Task;
    let reentrant: unknown;
    task = owner.spawn(
      (signal) =>
        new Promise<void>((resolve) => {
          signal.addEventListener(
            "abort",
            () => {
              reentrant = task[Symbol.asyncDispose]();
              resolve();
            },
            { once: true },
          );
          started.resolve();
        }),
    );
    await started.promise;
    const completion = task[Symbol.asyncDispose]();
    await completion;
    expect(reentrant).toBe(completion);
    await owner.stop();
  });

  it("reports failures after cancellation unless rejection is the cancellation outcome", async () => {
    const failure = new Error("shutdown flush failed");
    const report = vi.fn<(error: unknown) => void>();
    const owner = lifetime(report);
    const started = Promise.withResolvers<void>();
    let count = 0;
    const run = (reason: (signal: AbortSignal) => unknown) =>
      owner.spawn(
        (signal) =>
          new Promise<never>((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(reason(signal)), { once: true });
            if (++count === 2) started.resolve();
          }),
      );
    const failed = run(() => failure);
    const cancelled = run((signal) => signal.reason);
    await started.promise;
    await Promise.all([failed[Symbol.asyncDispose](), cancelled[Symbol.asyncDispose]()]);
    expect(report).toHaveBeenCalledExactlyOnceWith(failure);
    await owner.stop();
  });

  it("runs cleanup in LIFO order and attempts every item despite failure", async () => {
    const owner = lifetime();
    const trace: string[] = [];
    owner.defer(() => {
      trace.push("first");
      throw new Error("first failed");
    });
    owner.defer(async () => {
      trace.push("second");
      throw new Error("second failed");
    });
    owner.defer(() => {
      trace.push("third");
    });
    await expect(owner.stop()).rejects.toMatchObject({ errors: expect.any(Array) });
    expect(trace).toEqual(["third", "second", "first"]);
    expect(owner.snapshot().unresolved).toHaveLength(2);
    expect(owner.phase).toBe("quarantined");
  });

  it("awaits early cleanup still in flight during parent disposal", async () => {
    const owner = lifetime();
    const entered = Promise.withResolvers<void>();
    const barrier = Promise.withResolvers<void>();
    const cleanup = owner.defer(async () => {
      entered.resolve();
      await barrier.promise;
    });
    const early = cleanup[Symbol.asyncDispose]();
    await entered.promise;
    let stopped = false;
    const stopping = owner.stop().then(() => {
      stopped = true;
    });
    await Promise.resolve();
    expect(stopped).toBe(false);
    barrier.resolve();
    await Promise.all([early, stopping]);
    expect(stopped).toBe(true);
  });

  it("publishes cleanup completion before reentrant disposal", async () => {
    const owner = lifetime();
    let cleanup!: AsyncDisposable;
    let reentrant: unknown;
    const release = vi.fn<() => void>(() => {
      reentrant = cleanup[Symbol.asyncDispose]();
    });
    cleanup = owner.defer(release);
    const completion = cleanup[Symbol.asyncDispose]();
    await completion;
    expect(reentrant).toBe(completion);
    expect(release).toHaveBeenCalledOnce();
    await owner.stop();
  });

  it("projects nested resource ownership into immutable values", async () => {
    const owner = lifetime();
    expect(() => owner.child("")).toThrow("non-empty");
    expect(() => owner.child(" padded ")).toThrow("whitespace");
    owner.defer(() => undefined);
    const session = owner.child("session");
    session.defer(() => undefined);
    const connection = session.child("connection");
    connection.defer(() => undefined);
    const snapshot = owner.snapshot();
    expect(snapshot.children[0]?.children[0]).toMatchObject({ label: "connection", cleanups: 1 });
    expect(Object.isFrozen(snapshot.children[0]?.children)).toBe(true);
    await connection[Symbol.asyncDispose]();
    expect(owner.snapshot().children[0]?.children).toEqual([]);
    await session[Symbol.asyncDispose]();
    expect(owner.snapshot().children).toEqual([]);
    expect(snapshot.children[0]?.children).toHaveLength(1);
    await owner.stop();
  });

  it("does not publish listeners or contributions from failed setup", async () => {
    const items = extensionPoint<string>("staged/items");
    const notice = event<string>("staged/notice");
    const listener = vi.fn<() => void>();
    const notified = vi.fn<() => void>();
    let emit!: (value: string) => Promise<void>;
    await using host = createHost();
    await installPlugin(host, {
      name: "emitter",
      setup({ events }) {
        emit = (value) => events.emit(notice, value);
      },
    });
    await host.start();
    const view = host.contributions(items);
    view.subscribe(notified);
    const change = host.change();
    stagePlugin(change, {
      name: "broken",
      setup({ events, contributions }) {
        events.on(notice, listener);
        contributions.add(items, "broken", "visible");
        throw new Error("setup failed");
      },
    });
    await expect(host.apply(await host.plan(change))).rejects.toMatchObject({
      details: { outcome: "restored" },
      cause: { message: "setup failed" },
    });
    expect(host.status).toBe("running");
    expect(view.get().length).toBe(0);
    expect(notified).not.toHaveBeenCalled();
    await emit("after");
    expect(listener).not.toHaveBeenCalled();
  });

  it("uses standard Disposable for early event and contribution release", async () => {
    const owner = lifetime();
    const hub = new EventHub();
    const registry = new ContributionRegistry(() => undefined);
    const token = extensionPoint<string>("disposable");
    const listener = vi.fn<() => void>();
    const subscription = hub.stage("notice", listener, owner);
    const contribution = registry.store<string>(token.id).stage("owner", "item", "first", owner);
    owner.publish();
    {
      using owned = subscription;
      expect(owned).toBe(subscription);
      await hub.emit("notice", undefined);
    }
    await hub.emit("notice", undefined);
    expect(listener).toHaveBeenCalledOnce();
    {
      using owned = contribution;
      expect(owned).toBe(contribution);
    }
    expect(() => contribution.update("late")).toThrow("disposed");
    contribution[Symbol.dispose]();
    await owner.stop();
  });

  it("supports await using for asynchronous child ownership", async () => {
    const owner = lifetime();
    const session = owner.child("session");
    const trace: string[] = [];
    session.defer(async () => {
      await Promise.resolve();
      trace.push("closed");
    });
    {
      await using owned = session;
      trace.push("open");
      expect(owned.signal.aborted).toBe(false);
    }
    trace.push("after");
    expect(trace).toEqual(["open", "closed", "after"]);
    await owner.stop();
    expect(trace).toEqual(["open", "closed", "after"]);
  });

  it("publishes a scope tree with a child still finishing cleanup", async () => {
    const owner = lifetime();
    const child = owner.child("child");
    const grandchild = child.child("grandchild");
    const draining = Promise.withResolvers<void>();
    grandchild.defer(() => draining.promise);
    const closing = grandchild[Symbol.asyncDispose]();
    const registry = new ContributionRegistry(() => undefined);
    const token = extensionPoint<string>("disposing-child");
    registry.scope(owner, "owner").add(token, "kept", "value", child);
    owner.publish();
    expect(
      await registry
        .store<string>(token.id)
        .hostView()
        .use({ installation: "owner", key: "kept" }, (value) => [value]),
    ).toEqual(["value"]);
    draining.resolve();
    await closing;
    await owner.stop();
  });

  it("publishes declarations from a child created after the root commit", async () => {
    const owner = lifetime();
    const registry = new ContributionRegistry(() => undefined);
    const point = extensionPoint<string>("late");
    const contributions = registry.scope(owner, "owner");
    const view = registry.store<string>(point.id).hostView();
    owner.publish();
    const child = owner.child("outer").child("inner");
    contributions.add(point, "key", "value", child);
    expect(await Promise.all(view.get().map((id) => view.use(id, (value) => value)))).toEqual([
      "value",
    ]);
    await owner.stop();
  });
});

it("allows a cancelling parent task to await its child's disposal", async () => {
  const owner = new Lifetime({ label: "owner", report: () => undefined });
  const parent = owner.handle.child("parent");
  const child = parent.child("child");
  const entered = Promise.withResolvers<void>();
  let childReleased = false;
  let parentCompleted = false;
  child.defer(() => {
    childReleased = true;
  });
  parent.spawn(async (signal) => {
    const aborted = new Promise<void>((resolve) =>
      signal.addEventListener("abort", () => resolve(), { once: true }),
    );
    entered.resolve();
    await aborted;
    await child[Symbol.asyncDispose]();
    parentCompleted = true;
  });
  await entered.promise;
  await parent[Symbol.asyncDispose]();
  expect(childReleased).toBe(true);
  expect(parentCompleted).toBe(true);
  await owner.stop();
});

it.each([false, true])(
  "reports an independent Task failure when disposal overtakes its result reaction (async: %s)",
  async (asynchronous) => {
    const failure = new DOMException("independent task", "AbortError");
    const report = vi.fn<(error: unknown) => void>();
    const entered = Promise.withResolvers<void>();
    let task!: Task;
    await using host = createHost({ onError: report });
    await installPlugin(
      host,
      {
        name: "owned.task",
        setup(context) {
          const fail = (signal: AbortSignal): never => {
            expect(signal.aborted).toBe(false);
            entered.resolve();
            throw failure;
          };
          task = context.lifetime.spawn(asynchronous ? async (signal) => fail(signal) : fail);
        },
      },
      "owner",
    );
    const started = host.start();
    await entered.promise;
    const disposed = task[Symbol.asyncDispose]();
    await expect(task.result).rejects.toBe(failure);
    await disposed;
    await started;
    expect(report).toHaveBeenCalledExactlyOnceWith(failure);
  },
);

it("keeps independently disposed Tasks from sharing cancellation provenance", async () => {
  const report = vi.fn<(error: unknown) => void>();
  const previousCancellation = Promise.withResolvers<unknown>();
  const rejected = Promise.withResolvers<void>();
  let first!: Task;
  let second!: Task;
  const host = createHost({ onError: report });
  await installPlugin(host, {
    name: "owner",
    setup({ lifetime }) {
      first = lifetime.spawn(
        (signal) =>
          new Promise<void>((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          }),
      );
      second = lifetime.spawn(async (signal) => {
        const reason = await previousCancellation.promise;
        expect(signal.aborted).toBe(false);
        rejected.resolve();
        throw reason;
      });
    },
  });
  try {
    await host.start();
    await first[Symbol.asyncDispose]();
    const reason: unknown = await first.result.catch((error: unknown) => error);
    previousCancellation.resolve(reason);
    await rejected.promise;
    const closing = second[Symbol.asyncDispose]();
    await expect(second.result).rejects.toBe(reason);
    await closing;
    expect(report).toHaveBeenCalledExactlyOnceWith(reason);
  } finally {
    previousCancellation.resolve(new Error("test finished"));
    await host.stop();
  }
});

it("isolates listener ownership across retired Lifetime signals", async () => {
  const lifetime = new Lifetime({ label: "root", report() {} });
  const firstChild = lifetime.child("a");
  const secondChild = lifetime.child("b");
  await lifetime.stop();
  const listener = vi.fn<() => void>();
  const retired = firstChild.signal;
  retired.addEventListener("abort", listener);
  try {
    expect(retired.aborted).toBe(true);
    expect(firstChild.signal).toBe(retired);
    expect(secondChild.signal).not.toBe(retired);
    secondChild.signal.dispatchEvent(new Event("abort"));
    expect(listener).not.toHaveBeenCalled();
  } finally {
    retired.removeEventListener("abort", listener);
  }
});

it.each(["task", "acquisition"] as const)(
  "joins the real %s even when its public result is decorated by application code",
  async (kind) => {
    const owner = new Lifetime({ label: "owner", report() {} });
    const entered = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const cleanup = vi.fn<() => void>();
    owner.handle.defer(cleanup);
    const pending = async () => {
      entered.resolve();
      await gate.promise;
      return { [Symbol.dispose]() {} };
    };
    const result =
      kind === "task" ? owner.handle.spawn(pending).result : owner.handle.acquire(pending);
    const outcome = result.catch(() => undefined);
    await entered.promise;
    // oxlint-disable-next-line unicorn/no-thenable -- the caller must not control the owner’s internal join
    Object.defineProperty(result, "then", {
      value: (accept: () => void) => Promise.resolve().then(accept),
    });
    const closing = owner.stop();
    try {
      await setImmediate();
      expect(cleanup).not.toHaveBeenCalled();
      expect(owner.snapshot().phase).toBe("disposing");
    } finally {
      gate.resolve();
      await outcome;
      await closing;
    }
    expect(cleanup).toHaveBeenCalledOnce();
  },
);

it.each(["deferred cleanup", "child"] as const)(
  "keeps an early %s shutdown receipt from authorizing parent release",
  async (kind) => {
    const root = new Lifetime({ label: "owner", report() {} });
    const entered = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const releaseParent = vi.fn<() => void>();
    root.defer(releaseParent);
    const release = () => {
      entered.resolve();
      return gate.promise;
    };
    const child = root.child("child");
    const registered = (kind === "child" ? child : root.handle).defer(release);
    const shared = (kind === "child" ? child : registered)[Symbol.asyncDispose]();
    await entered.promise;
    Reflect.defineProperty(shared, "constructor", { value: Object });
    // oxlint-disable-next-line unicorn/no-thenable -- reproduce tampering with an early shutdown receipt
    Reflect.defineProperty(shared, "then", {
      value: (accept: () => void) => Promise.resolve().then(accept),
    });
    Reflect.defineProperty(shared, "catch", {
      value: () => {
        throw new Error("caller-supplied catch");
      },
    });
    const result = Promise.allSettled([root.stop()]);
    try {
      await setImmediate();
      expect(releaseParent).not.toHaveBeenCalled();
    } finally {
      gate.resolve();
    }
    expect(await result).toMatchObject([{ status: "fulfilled" }]);
    expect(releaseParent).toHaveBeenCalledOnce();
  },
);

it("keeps Instance lifetime termination in the Engine while a plugin can retire its child", async () => {
  const value = service<number>("staging/owned-service");
  const release = vi.fn<() => void>();
  let child!: ChildLifetime;
  const host = createHost();
  await installPlugin(host, {
    name: "provider",
    provides: { value },
    setup({ lifetime }) {
      expect(Symbol.asyncDispose in lifetime).toBe(false);
      lifetime.defer(release);
      child = lifetime.child("request");
      return { value: 1 };
    },
  });
  await host.start();
  await child[Symbol.asyncDispose]();
  expect(release).not.toHaveBeenCalled();
  expect(await host.use(value, (current) => current)).toBe(1);
  await host.stop();
  expect(release).toHaveBeenCalledOnce();
});

function publicationFixture() {
  const releaseFailed = vi.fn<(failure: ReleaseFailure) => void>();
  const root = new Lifetime({ label: "publication-owner", report() {}, releaseFailed });
  const handle = root.child("child");
  const child = root.resolveOwner(handle);
  const hub = new EventHub();
  const invalidate = vi.fn<(current: SnapshotBatchMember) => void>((current) =>
    current.publishSnapshot(),
  );
  const store = new ContributionStore<number>({ invalidate, release() {} }, () => undefined);
  root.publish();
  return {
    root,
    child,
    hub,
    store,
    invalidate,
    releaseFailed,
  };
}

it.each(["listener", "contribution"] as const)(
  "keeps early %s withdrawal failures under the same Lifetime authority",
  async (kind) => {
    const { root, child, hub, store, invalidate, releaseFailed } = publicationFixture();
    const failure = new Error("publication could not be withdrawn");
    const handle =
      kind === "listener"
        ? hub.stage("notice", () => undefined, child)
        : store.stage("owner", "item", 1, child);
    const fail = () => {
      throw failure;
    };
    const withdraw =
      kind === "listener"
        ? vi.spyOn(hub, "delete").mockImplementation(fail)
        : invalidate.mockClear().mockImplementation(fail);
    expect(() => handle[Symbol.dispose]()).toThrow(failure);
    expect(() => handle[Symbol.dispose]()).toThrow(failure);
    expect(child.snapshot()).toMatchObject({
      publications: 1,
      unresolved: [{ kind: "publication", error: { message: failure.message } }],
    });
    expect(releaseFailed).toHaveBeenCalledExactlyOnceWith({
      owner: child,
      kind: "publication",
      error: failure,
    });
    await expect(root.stop()).rejects.toBeInstanceOf(AggregateError);
    expect(withdraw).toHaveBeenCalledOnce();
  },
);
