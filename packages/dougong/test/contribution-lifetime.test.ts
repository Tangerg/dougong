import { expect, it, vi } from "vitest";
import { ContributionStore } from "../src/contributions/contribution-store";
import { Lifetime, type ReleaseFailure } from "../src/lifetime/lifetime";

it.each(["Error", "undefined"] as const)(
  "retains the last view's failed %s release after its subscriptions close",
  async (reason) => {
    const failure = reason === "Error" ? new Error("Store release failed") : undefined;
    const releaseFailed = vi.fn<(failure: ReleaseFailure) => void>();
    const owner = new Lifetime({
      label: "failed-contribution-retention",
      report() {},
      releaseFailed,
    });
    const release = vi.fn<() => void>(() => {
      throw failure;
    });
    const store = new ContributionStore<number>(
      { invalidate: (current) => current.publishSnapshot(), release },
      () => undefined,
    );
    const view = store.view(owner);
    const first = view.subscribe(() => undefined);
    const second = view.subscribe(() => undefined);
    first[Symbol.dispose]();
    expect(release).not.toHaveBeenCalled();

    const stopped = owner.stop();
    await expect(stopped).rejects.toMatchObject({ errors: [failure] });
    expect(owner.stop()).toBe(stopped);
    expect(releaseFailed).toHaveBeenCalledExactlyOnceWith({
      owner,
      kind: "cleanup",
      error: failure,
    });
    expect(owner.snapshot().cleanups).toBe(1);
    second[Symbol.dispose]();
    expect(release).toHaveBeenCalledOnce();
  },
);
