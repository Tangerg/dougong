import { expect, it, vi } from "vitest";
import { createHost, definePlugin } from "../src/index";
import { SnapshotPublisher } from "../src/advanced";
import { stagePlugin } from "../../../shared/test-support/plugins";

it.each(["start", "apply", "stop"] as const)(
  "keeps foreign observation failures with their publisher without rejecting a committed Host %s",
  async (operation) => {
    const observerFailure = new Error("external observer failed");
    const foreignReport = vi.fn<(error: unknown) => void>();
    using publisher = new SnapshotPublisher(() => 1, foreignReport);
    using _externalSubscription = publisher.view.subscribe(() => {
      throw observerFailure;
    });
    const report = vi.fn<(error: unknown) => void>();
    const host = createHost({ onError: report });
    if (operation !== "start") await host.start();
    const previousRevision = host.stateRevision;
    let change: Promise<unknown>;
    const targetStatus = operation === "stop" ? "stopped" : "running";
    let observed = false;
    using _diagnosticsSubscription = host.diagnostics.subscribe(() => {
      if (!observed && host.status === targetStatus && host.stateRevision > previousRevision) {
        observed = true;
        publisher.invalidate();
      }
    });
    if (operation === "apply") {
      const draft = host.change();
      stagePlugin(draft, { name: "candidate", setup() {} });
      change = host.apply(await host.plan(draft));
    } else change = host[operation]();
    const outcome = await change.then(
      (value) => ({ status: "fulfilled", value }),
      (error: unknown) => ({ status: "rejected", error }),
    );
    expect(host.status).toBe(targetStatus);
    expect(host.stateRevision).toBe(previousRevision + 1);
    await host.stop();
    expect(outcome.status).toBe("fulfilled");
    expect(observed).toBe(true);
    expect(foreignReport).toHaveBeenCalledExactlyOnceWith(observerFailure);
    expect(report).not.toHaveBeenCalled();
  },
);

it("preserves the failed-and-restored outcome while foreign observation failures stay with their publisher", async () => {
  const setupFailure = new Error("candidate failed");
  const observerFailure = new Error("observer failed");
  const report = vi.fn<(error: unknown) => void>();
  const foreignReport = vi.fn<(error: unknown) => void>();
  using publisher = new SnapshotPublisher(() => 1, foreignReport);
  using _externalSubscription = publisher.view.subscribe(() => {
    throw observerFailure;
  });
  const original = definePlugin({ name: "original", setup() {} });
  const host = createHost({ onError: report });
  const initial = host.change();
  initial.install("target", { plugin: original });
  await host.apply(await host.plan(initial));
  await host.start();
  const before = host.stateRevision;
  let observed = false;
  using _diagnosticsSubscription = host.diagnostics.subscribe(() => {
    if (!observed && host.status === "running" && host.stateRevision > before) {
      observed = true;
      publisher.invalidate();
    }
  });
  const draft = host.change();
  draft.replace(host.installation("target")!, {
    plugin: definePlugin({
      name: "broken",
      setup() {
        throw setupFailure;
      },
    }),
  });
  const error = await host.apply(await host.plan(draft)).catch((failure: unknown) => failure);
  expect(host.status).toBe("running");
  expect(host.stateRevision).toBe(before + 1);
  await host.stop();
  expect(error).toMatchObject({
    code: "TRANSITION_FAILED",
    details: { outcome: "restored" },
    cause: setupFailure,
  });
  expect(observed).toBe(true);
  expect(foreignReport).toHaveBeenCalledExactlyOnceWith(observerFailure);
  expect(report).not.toHaveBeenCalled();
});
