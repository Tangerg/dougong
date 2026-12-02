import { expect, it, vi } from "vitest";
import { batch, computed, signal } from "../src";

it.each(["batch", "computed", "subscriber"] as const)(
  "observes the asynchronous result rejected at the %s boundary",
  async (boundary) => {
    const failure = new Error("async reactive callback failed");
    const observe = vi.fn<(resolve: unknown, reject: (error: unknown) => void) => void>(
      (_resolve, reject) => reject(failure),
    );
    // oxlint-disable-next-line unicorn/no-thenable -- The boundary must observe a rejected thenable result.
    const result: object = { then: observe };
    const source = signal(0);
    const subscription = boundary === "subscriber" ? source.subscribe(() => result) : undefined;

    expect(() => {
      if (boundary === "batch") batch(() => result);
      else if (boundary === "computed") computed(() => result).get();
      else source.set(1);
    }).toThrow(TypeError);
    await Promise.resolve();
    expect(observe).toHaveBeenCalledOnce();
    subscription?.[Symbol.dispose]();
  },
);
