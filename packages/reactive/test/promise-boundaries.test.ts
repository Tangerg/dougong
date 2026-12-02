import { expect, it, vi } from "vitest";
import { batch, bridge, computed, observe, signal, type ObservationOwner } from "../src";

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

it.each(["subscription", "bridge cleanup", "observation cleanup", "child", "drain"] as const)(
  "observes an asynchronous %s factory rejected by the synchronous attachment boundary",
  async (boundary) => {
    const rejection = new Error("factory failed");
    const observeRejection = vi.fn<(_resolve: unknown, reject: (error: unknown) => void) => void>(
      (_resolve: unknown, reject: (error: unknown) => void) => reject(rejection),
    );
    const invalid = new Proxy(
      {},
      { get: (_target, key) => (key === "then" ? observeRejection : undefined) },
    ) as never;
    const resource = { async [Symbol.asyncDispose]() {} };
    const owner: ObservationOwner = {
      defer: (dispose) =>
        boundary.endsWith("cleanup")
          ? invalid
          : {
              async [Symbol.asyncDispose]() {
                await dispose();
              },
            },
      child: () => (boundary === "child" ? invalid : resource),
      spawn: () => invalid,
    };
    const source = {
      get: () => 1,
      subscribe: () => (boundary === "subscription" ? invalid : { [Symbol.dispose]() {} }),
    };
    expect(() => {
      if (boundary === "bridge cleanup" || boundary === "subscription") bridge(owner, source);
      else observe(owner, source, () => {});
    }).toThrow(TypeError);
    await Promise.resolve();
    expect(observeRejection).toHaveBeenCalledOnce();
  },
);
