import { getEventListeners } from "node:events";
import { setImmediate } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";
import { abandonOnAbort } from "../src/abandon-on-abort";

describe("scheduling an external operation", () => {
  it("does not start work when aborted immediately after registration", async () => {
    const controller = new AbortController();
    const reason = new Error("retired");
    const start = vi.fn<() => Promise<string>>(() => Promise.resolve("unused"));
    controller.signal.addEventListener("abort", (event) => event.stopImmediatePropagation(), {
      once: true,
    });
    const result = abandonOnAbort(controller.signal, start);

    controller.abort(reason);

    await expect(result).rejects.toBe(reason);
    expect(start).not.toHaveBeenCalled();
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
  });

  it("does not start work when an earlier microtask aborts the signal", async () => {
    const controller = new AbortController();
    const reason = new Error("retired before start");
    const start = vi.fn<() => Promise<string>>(() => Promise.resolve("unused"));
    queueMicrotask(() => controller.abort(reason));

    const result = abandonOnAbort(controller.signal, start);

    await expect(result).rejects.toBe(reason);
    expect(start).not.toHaveBeenCalled();
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
  });

  it("does not yield between checking cancellation and starting work", async () => {
    const controller = new AbortController();
    const reason = new Error("retired in the next microtask");
    const operation = Promise.withResolvers<void>();
    const abortedAtStart: boolean[] = [];
    const result = abandonOnAbort(controller.signal, () => {
      abortedAtStart.push(controller.signal.aborted);
      return operation.promise;
    });

    // This abort falls between check and start if they run in separate Promise reactions.
    queueMicrotask(() => controller.abort(reason));
    await expect(result).rejects.toBe(reason);
    operation.resolve();
    await setImmediate();

    expect(abortedAtStart).toEqual([false]);
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
  });
});
