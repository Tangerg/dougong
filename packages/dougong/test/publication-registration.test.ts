import { expect, it, vi } from "vitest";
import {
  ContributionStore,
  type SnapshotBatchMember,
} from "../src/contributions/contribution-store";
import { EventHub } from "../src/events/event-hub";
import { Lifetime, type ReleaseFailure } from "../src/lifetime/lifetime";

function fixture() {
  const releaseFailed = vi.fn<(failure: ReleaseFailure) => void>();
  const root = new Lifetime({ label: "publication-owner", report() {}, releaseFailed });
  const handle = root.child("child");
  const child = root.resolveOwner({ lifetime: handle });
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
    const { root, child, hub, store, invalidate, releaseFailed } = fixture();
    const failure = new Error("publication could not be withdrawn");
    const handle =
      kind === "listener"
        ? hub.stage("notice", () => undefined, child)
        : store.stage("owner/item", 1, child, () => undefined);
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
