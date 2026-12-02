import { expect, it, vi } from "vitest";
import { ContributionStore } from "../src/contributions/contribution-store";
import { Lifetime, type ReleaseFailure } from "../src/lifetime/lifetime";

it.each(["Error", "undefined"] as const)(
  "keeps a subscription's failed %s release owned and rethrows its original outcome",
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
    const subscription = store.subscribe(() => undefined, owner);
    const dispose = () => {
      try {
        subscription[Symbol.dispose]();
      } catch (error) {
        return error;
      }
      throw new Error("Expected subscription disposal to fail");
    };
    try {
      for (const outcome of Array.from({ length: 2 }, dispose)) {
        expect(outcome).toBe(failure);
      }
      expect(release).toHaveBeenCalledOnce();
      expect(releaseFailed).toHaveBeenCalledExactlyOnceWith({
        owner,
        kind: "cleanup",
        error: failure,
      });
      expect(owner.snapshot().cleanups).toBe(1);
    } finally {
      await expect(owner.stop()).rejects.toMatchObject({ errors: [failure] });
    }
    expect(dispose()).toBe(failure);
    expect(release).toHaveBeenCalledOnce();
  },
);
