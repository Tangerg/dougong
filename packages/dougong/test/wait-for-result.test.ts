import { getEventListeners } from "node:events";
import { setImmediate } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";
import { expectCollected } from "../../../shared/test-support/garbage";
import { decoratedReceipt } from "../../../shared/test-support/decorated-receipt";
import { waitForResult } from "../src/advanced";

describe("waiting for an external result", () => {
  it("delivers the completed operation's value from a decorated native receipt", async () => {
    const receipt = decoratedReceipt(Promise.resolve("complete"), "submitted");
    const result = waitForResult(new AbortController().signal, () => receipt);
    expect(await result).toBe("complete");
  });

  it("does not register listeners or start work on repeated pre-cancelled calls", async () => {
    const signal = AbortSignal.abort();
    const start = vi.fn<() => Promise<string>>(() => Promise.resolve("unused"));

    for (let attempt = 0; attempt < 32; attempt++) {
      await expect(waitForResult(signal, start)).rejects.toBe(signal.reason);
      expect(getEventListeners(signal, "abort")).toHaveLength(0);
    }

    expect(start).not.toHaveBeenCalled();
  });

  it("starts synchronously and detaches even if another listener suppresses the abort event", async () => {
    const controller = new AbortController();
    controller.signal.addEventListener("abort", (event) => event.stopImmediatePropagation(), {
      once: true,
    });
    const operation = Promise.withResolvers<number>();
    const start = vi.fn<(child: AbortSignal) => Promise<number>>(() => operation.promise);
    const result = waitForResult(controller.signal, start);
    expect(start).toHaveBeenCalledOnce();
    const child = start.mock.calls[0]![0];
    expect(child).not.toBe(controller.signal);
    expect(child.aborted).toBe(false);
    controller.abort("cancelled");
    expect(child.aborted).toBe(true);
    expect(child.reason).toMatchObject({ name: "AbortError" });
    operation.resolve(42);
    await expect(result).rejects.toBe("cancelled");
  });

  it("keeps cancellation when start aborts and throws synchronously", async () => {
    const controller = new AbortController();
    const result = waitForResult(controller.signal, () => {
      controller.abort("cancelled");
      throw new Error("late failure");
    });
    await expect(result).rejects.toBe("cancelled");
  });

  it("returns completion and removes only its own listener", async () => {
    const controller = new AbortController();
    const unrelated = vi.fn<(event: Event) => void>();
    controller.signal.addEventListener("abort", unrelated, { once: true });
    const result = waitForResult(controller.signal, () => Promise.resolve("complete"));

    await expect(result).resolves.toBe("complete");

    expect(getEventListeners(controller.signal, "abort")).toEqual([unrelated]);
    controller.abort();
    expect(unrelated).toHaveBeenCalledOnce();
    await expect(result).resolves.toBe("complete");
  });

  it("returns the original failure and releases the listener", async () => {
    const controller = new AbortController();
    const failure = new Error("operation failed");
    const result = waitForResult(controller.signal, () => Promise.reject(failure));

    await expect(result).rejects.toBe(failure);

    expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
    controller.abort();
    await expect(result).rejects.toBe(failure);
  });

  it("observes synchronous start failures and releases the listener", async () => {
    const controller = new AbortController();
    const failure = new Error("start failed");
    const result = waitForResult(controller.signal, () => {
      throw failure;
    });

    await expect(result).rejects.toBe(failure);

    expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
  });

  it("keeps cancellation when start itself aborts before returning a result", async () => {
    const controller = new AbortController();
    const reason = new Error("retired inside start");
    const start = vi.fn<() => Promise<string>>(() => {
      controller.abort(reason);
      return Promise.resolve("late success");
    });

    await expect(waitForResult(controller.signal, start)).rejects.toBe(reason);
    await setImmediate();

    expect(start).toHaveBeenCalledOnce();
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
  });

  it("settles cancellation once when the operation fulfills in the next microtask", async () => {
    const controller = new AbortController();
    const reason = new Error("retired before completion");
    const started = Promise.withResolvers<void>();
    const operation = Promise.withResolvers<string>();
    const result = waitForResult(controller.signal, () => {
      started.resolve();
      return operation.promise;
    });
    const fulfilled = vi.fn<(value: string) => void>();
    const rejected = vi.fn<(error: unknown) => void>();
    const observed = result.then(fulfilled, rejected);
    await started.promise;

    queueMicrotask(() => controller.abort(reason));
    queueMicrotask(() => operation.resolve("late success"));
    await observed;
    await setImmediate();

    expect(fulfilled).not.toHaveBeenCalled();
    expect(rejected).toHaveBeenCalledExactlyOnceWith(reason);
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
  });

  it.each(["fulfilled", "rejected", "thrown"] as const)(
    "releases cancellation as soon as external work is %s",
    async (outcome) => {
      const controller = new AbortController();
      const operation = Promise.withResolvers<string>();
      const failure = new Error("operation failed");
      let child!: AbortSignal;
      const result = waitForResult(controller.signal, (signal) => {
        child = signal;
        if (outcome === "thrown") throw failure;
        return operation.promise;
      });
      if (outcome === "fulfilled") operation.resolve("complete");
      else if (outcome === "rejected") operation.reject(failure);
      if (outcome === "thrown") controller.abort();
      else queueMicrotask(() => controller.abort());
      const observed = await result.then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
      );
      expect(observed).toEqual(
        outcome === "fulfilled" ? { value: "complete" } : { error: failure },
      );
      expect(controller.signal.aborted).toBe(true);
      expect(child.aborted).toBe(false);
    },
  );

  it("observes a late rejection after the caller has stopped waiting", async () => {
    const controller = new AbortController();
    const reason = new Error("retired");
    const failure = new Error("late operation failure");
    const started = Promise.withResolvers<void>();
    const operation = Promise.withResolvers<never>();
    const unhandled = vi.fn<(reason: unknown, promise: Promise<unknown>) => void>();
    process.on("unhandledRejection", unhandled);

    try {
      const result = waitForResult(controller.signal, () => {
        started.resolve();
        return operation.promise;
      });
      await started.promise;
      controller.abort(reason);
      await expect(result).rejects.toBe(reason);
      expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);

      operation.reject(failure);
      await setImmediate();

      expect(unhandled).not.toHaveBeenCalled();
      await expect(result).rejects.toBe(reason);
    } finally {
      process.removeListener("unhandledRejection", unhandled);
    }
  });
});

it("detaches a cancelled waiter while its external operation remains pending", async () => {
  const operation = Promise.withResolvers<never>();
  const references = await abandonPendingWait(operation.promise);

  try {
    await expectCollected(references);
  } finally {
    operation.reject(new Error("late failure remains observed"));
    await setImmediate();
  }
});

async function abandonPendingWait(operation: Promise<never>) {
  const controller = new AbortController();
  const reason = { request: "retired" };
  let child!: WeakRef<AbortSignal>;
  const start = (signal: AbortSignal) => {
    child = new WeakRef(signal);
    return operation;
  };
  const result = waitForResult(controller.signal, start);
  await setImmediate();
  controller.abort(reason);
  await result.catch(() => undefined);
  return {
    child,
    signal: new WeakRef(controller.signal),
    reason: new WeakRef(reason),
    result: new WeakRef(result),
    start: new WeakRef(start),
  };
}
