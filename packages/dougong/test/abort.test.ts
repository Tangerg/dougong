import { execFileSync } from "node:child_process";
import { getEventListeners } from "node:events";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { collectGarbage, expectCollected } from "../../../shared/test-support/garbage";
import { onAbort } from "../src/advanced";

it("rejects asynchronous abort callbacks on both entry paths without losing their rejections", () => {
  const fixture = fileURLToPath(new URL("./fixtures/abort-callbacks.mjs", import.meta.url));
  // An isolated process observes unhandled rejections without failing the test runner.
  const output = execFileSync(process.execPath, [fixture], { encoding: "utf8", timeout: 5_000 });
  expect(JSON.parse(output)).toEqual({
    results: ["already", "later"].flatMap((timing) =>
      ["promise", "decorated", "thenable", "throw"].map((kind) => ({
        timing,
        kind,
        calls: 1,
        sameReason: true,
        failureVisible: true,
        thenCalls: kind === "thenable" ? 1 : 0,
        sameReceiver: true,
      })),
    ),
    unhandled: 0,
  });
});

const SOURCE_KINDS = ["controller", "composite"] as const;
type SourceKind = (typeof SOURCE_KINDS)[number];

function captureDependents<T>(register: () => T) {
  const nativeAny = AbortSignal.any;
  const dependents: WeakRef<AbortSignal>[] = [];
  // Spy call histories would themselves retain the source under inspection.
  AbortSignal.any = (signals) => {
    const dependent = nativeAny.call(AbortSignal, signals);
    dependents.push(new WeakRef(dependent));
    return dependent;
  };
  try {
    return { value: register(), dependents };
  } finally {
    AbortSignal.any = nativeAny;
  }
}

function subscription(source: AbortSignal) {
  const payload = { calls: 0 };
  const reasons: unknown[] = [];
  const callback = (reason: unknown) => {
    payload.calls++;
    reasons.push(reason);
  };
  const { value: unsubscribe, dependents } = captureDependents(() => onAbort(source, callback));
  return {
    unsubscribe,
    reasons,
    references: {
      source: new WeakRef(source),
      callback: new WeakRef(callback),
      payload: new WeakRef(payload),
      dependents,
    },
  };
}

function controllerSubscription(kind: SourceKind) {
  const controller = new AbortController();
  const source = kind === "composite" ? AbortSignal.any([controller.signal]) : controller.signal;
  return { controller, ...subscription(source) };
}

function abandonedSubscription(kind: SourceKind) {
  return controllerSubscription(kind).references;
}

function retainedUnsubscribe(kind: SourceKind) {
  const { unsubscribe, references, reasons } = controllerSubscription(kind);
  return { unsubscribe, references, reasons };
}

function retainedSource(kind: SourceKind) {
  const { controller, references, reasons } = controllerSubscription(kind);
  return { controller, references, reasons };
}

function activeSubscription(source: AbortSignal) {
  const { references, reasons } = subscription(source);
  return { references, reasons };
}

function expectObservationReleased(
  references: ReturnType<typeof subscription>["references"],
  ...others: ReadonlyArray<readonly [string, WeakRef<object>]>
) {
  return expectCollected({
    callback: references.callback,
    payload: references.payload,
    ...Object.fromEntries(
      references.dependents.map((dependent, index) => [`dependent ${index}`, dependent]),
    ),
    ...Object.fromEntries(others),
  });
}

describe("abort observation retention", () => {
  it.each(SOURCE_KINDS)(
    "collects abandoned %s observations and their native dependents",
    async (kind) => {
      const references = abandonedSubscription(kind);
      await expectObservationReleased(references, ["source", references.source]);
    },
  );

  it.each(SOURCE_KINDS)(
    "retains a %s observation only until its retained handle detaches",
    async (kind) => {
      const fixture = retainedUnsubscribe(kind);
      await collectGarbage();
      expect(fixture.references.source.deref() !== undefined).toBe(true);
      expect(fixture.references.callback.deref() !== undefined).toBe(true);
      expect(fixture.references.payload.deref()?.calls).toBe(0);
      fixture.unsubscribe();
      fixture.unsubscribe();
      await expectObservationReleased(fixture.references, ["source", fixture.references.source]);
      expect(typeof fixture.unsubscribe).toBe("function");
      expect(fixture.reasons).toEqual([]);
    },
  );

  it.each(SOURCE_KINDS)(
    "retains a %s callback while its upstream controller remains active",
    async (kind) => {
      const fixture = retainedSource(kind);
      await collectGarbage();
      expect(fixture.references.payload.deref()?.calls).toBe(0);
      const reason = { requested: true };
      fixture.controller.abort(reason);
      fixture.controller.abort();
      expect(fixture.reasons).toEqual([reason]);
      await expectObservationReleased(fixture.references);
      expect(fixture.controller.signal.reason).toBe(reason);
    },
  );

  it("detaches one observation without releasing another callback owned by the same source", async () => {
    const controller = new AbortController();
    const removed = subscription(controller.signal);
    const active = activeSubscription(controller.signal);
    removed.unsubscribe();
    await expectObservationReleased(removed.references);
    expect(active.references.payload.deref()?.calls).toBe(0);
    const reason = { requested: true };
    controller.abort(reason);
    expect(removed.reasons).toEqual([]);
    expect(active.reasons).toEqual([reason]);
    await expectObservationReleased(active.references);
  });
});

it.each(["timeout", "composite"] as const)(
  "rolls back a %s registration when the native listener hook rejects a shadow accessor",
  async (kind) => {
    const timeoutMilliseconds = 60_000;
    const controller = new AbortController();
    const signal =
      kind === "timeout"
        ? AbortSignal.timeout(timeoutMilliseconds)
        : AbortSignal.any([controller.signal]);
    const independent = vi.fn<() => void>();
    signal.addEventListener("abort", independent);
    const failure = new Error("native listener hook rejected the shadow accessor");
    Object.defineProperty(signal, "aborted", {
      get() {
        throw failure;
      },
    });
    const notified = vi.fn<() => void>();
    try {
      await expect(Promise.resolve().then(() => onAbort(signal, notified))).rejects.toBe(failure);
      expect(getEventListeners(signal, "abort")).toEqual([independent]);
      signal.dispatchEvent(new Event("abort"));
      expect(independent).toHaveBeenCalledOnce();
      expect(notified).not.toHaveBeenCalled();
    } finally {
      signal.removeEventListener("abort", independent);
    }
  },
);
