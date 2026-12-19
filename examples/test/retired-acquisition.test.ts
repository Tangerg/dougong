import { setImmediate } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";
import { createHost, type LifetimeContext } from "dougong";
import { service } from "dougong/contracts";
import { acquireForLifetime } from "../src/retired-acquisition";
import { installPlugin, stagePlugin } from "../../shared/test-support/plugins";

async function createFixture() {
  const report = vi.fn<(error: unknown) => void>();
  let owner!: LifetimeContext;
  const host = createHost({ onError: report });
  await installPlugin(
    host,
    {
      name: "examples.retired-acquisition",
      setup({ lifetime }) {
        owner = lifetime.child("application");
      },
    },
    "application",
  );
  await host.start();
  return {
    [Symbol.asyncDispose]: host[Symbol.asyncDispose],
    host,
    owner,
    generation: owner.child("generation"),
    operations: owner.child("external-operations"),
    report,
  };
}

describe("resource acquisition with explicit waiter retirement", () => {
  it.each(["already retired", "synchronously", "earlier microtask", "later microtask"] as const)(
    "submits work only while the generation is live when it retires %s",
    async (timing) => {
      await using fixture = await createFixture();
      const { generation, operations, report } = fixture;
      const admitted: boolean[] = [];
      const submission: LifetimeContext = {
        ...operations,
        spawn(run) {
          admitted.push(generation.signal.aborted);
          return operations.spawn(run);
        },
      };
      generation.signal.onAbort(() => false);
      let retirement: Promise<void> | undefined;
      const retire = () => {
        retirement = generation[Symbol.asyncDispose]();
      };
      if (timing === "already retired") {
        retire();
        await retirement;
      }
      if (timing === "earlier microtask") queueMicrotask(retire);
      const start = vi.fn<() => Promise<object>>(() => Promise.resolve({}));
      const dispose = vi.fn<(value: object) => void>();
      const submittedSignal = generation.signal;
      const observed = vi.fn<(reason: unknown) => void>();
      submittedSignal.onAbort(observed);
      const result = acquireForLifetime(generation, submission, start, dispose);
      if (timing === "synchronously") retire();
      if (timing === "later microtask") queueMicrotask(retire);

      const failure = await result.catch((error: unknown) => error);
      await retirement;
      expect(failure).toBe(submittedSignal.reason);
      expect(submittedSignal.aborted).toBe(true);
      expect(generation.signal === submittedSignal).toBe(timing === "already retired");
      await operations[Symbol.asyncDispose]();
      expect(admitted).toEqual(timing === "later microtask" ? [false] : []);
      expect(start).not.toHaveBeenCalled();
      expect(dispose).not.toHaveBeenCalled();
      expect(report).not.toHaveBeenCalled();
      expect(observed).toHaveBeenCalledExactlyOnceWith(submittedSignal.reason);
      expect(generation.signal.aborted).toBe(true);
    },
  );

  it.each(["abort first", "resolve first"])(
    "releases a late resource once with adjacent microtasks: %s",
    async (order) => {
      const { host, generation, operations, report } = await createFixture();
      const generationSignal = generation.signal;
      const started = Promise.withResolvers<void>();
      const operation = Promise.withResolvers<object>();
      const resource = { id: "old" };
      const dispose = vi.fn<(value: object) => void>();
      const delivered = vi.fn<(value: object) => void>();
      const start = vi.fn<() => Promise<object>>(() => {
        started.resolve();
        return operation.promise;
      });
      const waiter = generation.spawn(async () => {
        const result = await acquireForLifetime(generation, operations, start, dispose);
        if (result.status === "acquired") delivered(result.value);
      });
      let retirement: Promise<void> | undefined;
      try {
        await started.promise;
        const abort = () => {
          retirement = generation[Symbol.asyncDispose]();
        };
        const resolve = () => operation.resolve(resource);
        for (const reaction of order === "abort first" ? [abort, resolve] : [resolve, abort]) {
          queueMicrotask(reaction);
        }
        await setImmediate();
        await retirement;
        await operations[Symbol.asyncDispose]();

        await expect(waiter.result).rejects.toBe(generationSignal.reason);
        expect(start).toHaveBeenCalledOnce();
        expect(delivered).not.toHaveBeenCalled();
        expect(dispose).toHaveBeenCalledExactlyOnceWith(resource);
        expect(report).not.toHaveBeenCalled();
      } finally {
        operation.resolve(resource);
        await host.stop();
      }
    },
  );

  it("reclaims late work if the operations owner retires while its destination stays open", async () => {
    const { host, generation, operations } = await createFixture();
    const started = Promise.withResolvers<void>();
    const factory = Promise.withResolvers<object>();
    const resource = {};
    const release = vi.fn<(resource: object) => void>();
    const result = acquireForLifetime(
      generation,
      operations,
      () => {
        started.resolve();
        return factory.promise;
      },
      release,
    );
    try {
      await started.promise;
      const draining = operations[Symbol.asyncDispose]();
      factory.resolve(resource);
      await expect(result).resolves.toEqual({ status: "retired" });
      await draining;
      expect(release).toHaveBeenCalledExactlyOnceWith(resource);
      expect(generation.signal.aborted).toBe(false);
    } finally {
      factory.resolve(resource);
      await host.stop();
    }
  });

  it("delivers an accepted resource once and releases it through the generation", async () => {
    await using fixture = await createFixture();
    const { generation, operations, report } = fixture;
    const resource = { id: "accepted" };
    const start = vi.fn<() => Promise<object>>(() => Promise.resolve(resource));
    const dispose = vi.fn<(value: object) => void>();
    Object.defineProperty(dispose, "bind", { value: undefined });
    const result = await acquireForLifetime(generation, operations, start, dispose);
    expect(result).toEqual({ status: "acquired", value: resource });
    expect(dispose).not.toHaveBeenCalled();

    await operations[Symbol.asyncDispose]();
    expect(dispose).not.toHaveBeenCalled();
    await Promise.all([generation[Symbol.asyncDispose](), generation[Symbol.asyncDispose]()]);

    expect(start).toHaveBeenCalledOnce();
    expect(dispose).toHaveBeenCalledExactlyOnceWith(resource);
    expect(report).not.toHaveBeenCalled();
  });
});

describe("acquisition failure ownership", () => {
  it("refuses to open a resource without a callable release operation", async () => {
    await using fixture = await createFixture();
    const { generation, operations, report } = fixture;
    const start = vi.fn<() => Promise<object>>(() => Promise.resolve({}));
    const result = await acquireForLifetime(generation, operations, start, undefined as never);

    expect(start).not.toHaveBeenCalled();
    expect(result).toMatchObject({ status: "failed", error: expect.any(TypeError) });
    expect(report).toHaveBeenCalledExactlyOnceWith(expect.any(TypeError));
  });

  it.each(["synchronous", "asynchronous"])(
    "projects a %s start failure without reporting it twice",
    async (mode) => {
      await using fixture = await createFixture();
      const { generation, operations, report } = fixture;
      const failure = new Error("start failed");
      const dispose = vi.fn<(value: object) => void>();
      const waiter = generation.spawn(() =>
        acquireForLifetime(
          generation,
          operations,
          () => {
            if (mode === "synchronous") throw failure;
            return Promise.reject(failure);
          },
          dispose,
        ),
      );
      const result = await waiter.result;

      expect(result).toMatchObject({ status: "failed", error: failure });
      if (result.status !== "failed") throw new Error("Expected a failed acquisition");
      expect(result.error).toBe(failure);
      await operations[Symbol.asyncDispose]();
      expect(report).toHaveBeenCalledExactlyOnceWith(result.error);
      expect(dispose).not.toHaveBeenCalled();
    },
  );

  it.each(["operation rejection", "synchronous disposal", "asynchronous disposal"] as const)(
    "reports an independent AbortError from late %s during Host shutdown",
    async (mode) => {
      const { host, generation, operations, report } = await createFixture();
      const generationSignal = generation.signal;
      const started = Promise.withResolvers<void>();
      const operation = Promise.withResolvers<object>();
      const resource = { id: "late" };
      const failure = new DOMException("independent adapter failure", "AbortError");
      const dispose = vi.fn<(value: object) => void | Promise<never>>(() => {
        if (mode === "synchronous disposal") throw failure;
        if (mode === "asynchronous disposal") return Promise.reject(failure);
        return undefined;
      });
      const waiter = generation.spawn(() =>
        acquireForLifetime(
          generation,
          operations,
          () => {
            started.resolve();
            return operation.promise;
          },
          dispose,
        ),
      );
      try {
        await started.promise;
        const stopping = host.stop();
        await setImmediate();
        expect(operations.signal.aborted).toBe(true);
        await expect(waiter.result).rejects.toBe(generationSignal.reason);

        if (mode === "operation rejection") operation.reject(failure);
        else operation.resolve(resource);
        const releaseFailed = mode !== "operation rejection";
        await expect(Promise.allSettled([stopping])).resolves.toMatchObject([
          releaseFailed
            ? { status: "rejected", reason: { code: "HOST_QUARANTINED" } }
            : { status: "fulfilled" },
        ]);
        const retained = host.diagnostics
          .get()
          .unresolved.flatMap((instance) =>
            instance.lifetime.children.flatMap((child) => child.children),
          );
        expect(retained).toMatchObject(
          releaseFailed
            ? [
                {
                  label: "external-operations",
                  unresolved: [{ kind: "cleanup" }],
                },
              ]
            : [],
        );
        await setImmediate();

        expect(report).toHaveBeenCalledExactlyOnceWith(failure);
        expect(dispose.mock.calls).toEqual(mode === "operation rejection" ? [] : [[resource]]);
      } finally {
        operation.resolve(resource);
        await Promise.allSettled([host.stop()]);
      }
    },
  );

  it.each(["released", "release failed"] as const)(
    "reclaims a resource refused by a sealed provider: %s",
    async (outcome) => {
      const { host, operations } = await createFixture();
      const provider = service<number>("examples/acquisition/provider");
      let generation!: LifetimeContext;
      const draining = Promise.withResolvers<void>();
      const finish = Promise.withResolvers<void>();
      const destination = createHost();
      const destinationChange = destination.change();
      stagePlugin(destinationChange, {
        name: "provider",
        provides: { provider },
        setup({ lifetime }) {
          generation = lifetime;
          return { provider: 1 };
        },
      });
      stagePlugin(destinationChange, {
        name: "consumer",
        requires: { provider },
        setup({ lifetime }) {
          lifetime.defer(() => {
            draining.resolve();
            return finish.promise;
          });
        },
      });
      await destination.apply(await destination.plan(destinationChange));
      const value = { id: "connection" };
      const releaseFailure = new Error("connection close failed");
      const dispose = vi.fn<(value: object) => void>(() => {
        if (outcome === "release failed") throw releaseFailure;
      });
      await destination.start();
      const stopping = destination.stop();
      try {
        await draining.promise;
        expect(generation.signal.aborted).toBe(false);
        const result = await acquireForLifetime(
          generation,
          operations,
          () => Promise.resolve(value),
          dispose,
        );
        const refused = expect.objectContaining({ code: "LIFETIME_DISPOSED" });
        const expectedError =
          outcome === "released" ? refused : { errors: [refused, releaseFailure] };
        expect(result).toMatchObject({ status: "failed", error: expectedError });
        const [shutdown] = await Promise.allSettled([host.stop()]);
        expect(shutdown).toMatchObject(
          outcome === "released"
            ? { status: "fulfilled" }
            : { status: "rejected", reason: { code: "HOST_QUARANTINED" } },
        );
        expect(dispose).toHaveBeenCalledExactlyOnceWith(value);
      } finally {
        finish.resolve();
        await stopping;
        await Promise.allSettled([host.stop()]);
      }
    },
  );
});
