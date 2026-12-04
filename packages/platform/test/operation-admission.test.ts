import { setImmediate } from "node:timers/promises";
import { getEventListeners } from "node:events";
import { createHost } from "dougong";
import { expect, it, vi } from "vitest";
import { createPlatform } from "../src";
import { emptyPlugin, select } from "./fixtures";

const callerFailure = new Error("caller withdrew activation");

it.each([
  ["caller", callerFailure],
  ["disposal", expect.objectContaining({ name: "AbortError" })],
] as const)(
  "keeps the first %s cancellation during activation publication",
  async (first, reason) => {
    const host = createHost();
    const load = vi.fn<(reference: string) => unknown>(() => emptyPlugin("sample"));
    const platform = createPlatform({
      id: "reentrant-operation-admission",
      host,
      apiVersion: "1.0.0",
      load,
    });
    const registration = await select(platform, "sample", "one");
    const caller = new AbortController();
    const signal = AbortSignal.any([caller.signal, AbortSignal.timeout(60_000)]);
    let disposing: Promise<void> | undefined;
    const disposingStatuses: Array<string | undefined> = [];
    using _subscription = platform.diagnostics.subscribe(() => {
      if (platform.status === "disposing") disposingStatuses.push(registration.snapshot?.status);
      if (platform.status !== "active" || registration.snapshot?.status !== "activating") return;
      if (first === "caller") caller.abort(callerFailure);
      disposing = platform[Symbol.asyncDispose]();
      if (first === "disposal") caller.abort(callerFailure);
    });

    const outcome = platform.activate([registration], { signal }).then(
      () => ({ status: "fulfilled" as const }),
      (error: unknown) => ({ status: "rejected" as const, error }),
    );
    try {
      expect(
        await Promise.race([outcome, setImmediate().then(() => ({ status: "pending" }))]),
      ).toEqual({
        status: "rejected",
        error: reason,
      });
      expect(load).not.toHaveBeenCalled();
      expect(disposingStatuses).toContain("activating");
      expect(
        await Promise.race([
          (disposing ?? platform[Symbol.asyncDispose]()).then(() => "settled"),
          setImmediate().then(() => "pending"),
        ]),
      ).toBe("settled");
      expect(platform.status).toBe("disposed");
      expect(platform.registrations()).toEqual([]);
      expect(getEventListeners(signal, "abort")).toEqual([]);
    } finally {
      await outcome;
      await platform[Symbol.asyncDispose]();
      await host.stop();
    }
  },
);
