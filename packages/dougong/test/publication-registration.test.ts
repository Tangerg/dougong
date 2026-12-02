import { expect, it, vi } from "vitest";
import { ContributionRegistry } from "../src/contributions/contribution-registry";
import { extensionPoint } from "../src/contracts/contracts";
import { EventHub } from "../src/events/event-hub";
import { Lifetime, type ReleaseFailure } from "../src/lifetime/lifetime";

function fixture() {
  const releaseFailed = vi.fn<(failure: ReleaseFailure) => void>();
  const root = new Lifetime({ label: "publication-owner", report() {}, releaseFailed });
  const handle = root.child("child");
  const child = root.resolveOwner({ lifetime: handle });
  const hub = new EventHub();
  const registry = new ContributionRegistry(() => undefined);
  const point = extensionPoint<number>("publication-registration/items");
  const store = registry.store<number>(point);
  const view = store.hostView();
  root.publish();
  return {
    root,
    child,
    hub,
    store,
    view,
    releaseFailed,
  };
}

it.each(["listener", "contribution"] as const)(
  "keeps early %s withdrawal failures under the same Lifetime authority",
  async (kind) => {
    const { root, child, hub, store, releaseFailed } = fixture();
    const failure = new Error("publication could not be withdrawn");
    const withdraw =
      kind === "listener"
        ? vi.spyOn(hub, "delete").mockImplementation(() => {
            throw failure;
          })
        : vi.spyOn(store, "removeContribution").mockImplementation(() => {
            throw failure;
          });
    const handle =
      kind === "listener"
        ? hub.stage("notice", () => undefined, child)
        : store.stage("owner/item", 1, child, () => undefined);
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
