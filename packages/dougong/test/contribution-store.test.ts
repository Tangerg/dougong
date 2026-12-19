import { describe, expect, it, vi } from "vitest";
import { expectCollected } from "../../../shared/test-support/garbage";
import { extensionPoint } from "../src/contracts/contracts";
import { ContributionRegistry } from "../src/contributions/contribution-registry";
import { ContributionStore } from "../src/contributions/contribution-store";
import { createContributionView } from "../src/contributions/contribution-view";
import { Lifetime } from "../src/lifetime/lifetime";

const owner = () => new Lifetime({ label: "owner", report: () => undefined });

describe("ContributionStore invariants", () => {
  it("commits publication state before notifying reentrant subscribers", async () => {
    let releases = 0;
    const store = new ContributionStore<number>({
      report() {},
      invalidate: (current) => current.publishSnapshot(),
      release: () => {
        releases++;
      },
    });
    const lifetime = owner();
    const contribution = store.stage("owner", "item", 1, lifetime);
    let subscription!: Disposable;
    subscription = store.subscribe(() => {
      contribution[Symbol.dispose]();
      subscription[Symbol.dispose]();
    });
    lifetime.publish();
    expect(store.snapshot).toEqual([]);
    expect(releases).toBe(1);
    subscription[Symbol.dispose]();
    await lifetime.stop();
    expect(releases).toBe(1);
  });

  it("releases a Store whose only claim was rejected and keeps one with a claim", async () => {
    const registry = new ContributionRegistry(() => undefined);
    const rejected = extensionPoint<number>("contribution/rejected");
    const claimed = extensionPoint<number>("contribution/claimed");
    const lifetime = owner();
    const closed = owner();
    await closed.stop();
    const unused = registry.store(rejected.id);
    expect(() => unused.stage("owner", "item", 1, closed)).toThrow("closed to new work");
    expect(registry.store(rejected.id)).not.toBe(unused);
    const held = registry.store(claimed.id);
    const claim = held.stage("owner", "item", 1, lifetime);
    expect(() => held.stage("owner", "item", 2, lifetime)).toThrow(TypeError);
    expect(registry.store(claimed.id)).toBe(held);
    claim[Symbol.dispose]();
    expect(registry.store(claimed.id)).not.toBe(held);
    await lifetime.stop();
  });

  it("retains a withdrawal failure without retaining the removed value through its handle", async () => {
    const failure = new Error("withdrawal failed");
    function withdraw() {
      let fail = false;
      const store = new ContributionStore<object>({
        report() {},
        invalidate(current) {
          if (fail) throw failure;
          current.publishSnapshot();
        },
        release() {},
      });
      const lifetime = owner();
      const value = {};
      const handle = store.stage("owner", "item", value, lifetime);
      lifetime.publish();
      fail = true;
      expect(() => handle[Symbol.dispose]()).toThrow(failure);
      return { handle, lifetime, value: new WeakRef(value) };
    }

    const retained = withdraw();
    await expectCollected({ value: retained.value });
    expect(() => retained.handle[Symbol.dispose]()).toThrow(failure);
    await expect(retained.lifetime.stop()).rejects.toMatchObject({ errors: [failure] });
  });

  it("detaches a retained Store and its subscriptions from their reporter when sealed", async () => {
    function createRetainedStore() {
      const reporter = { report() {} };
      const store = new ContributionStore<number>({
        invalidate: (current) => current.publishSnapshot(),
        release: () => undefined,
        report: reporter.report.bind(reporter),
      });
      const subscription = store.subscribe(() => {});
      store.seal();
      return { store, subscription, reporter: new WeakRef(reporter) };
    }

    const retained = createRetainedStore();
    await expectCollected({ reporter: retained.reporter });
    retained.subscription[Symbol.dispose]();
    expect(retained.store.snapshot).toBeUndefined();
  });
});

it.each(["Error", "undefined"] as const)(
  "retains a failed %s release when an owned subscription is the last observer",
  async (reason) => {
    const failure = reason === "Error" ? new Error("Store release failed") : undefined;
    const unjoinedFailure = vi.fn<(error: unknown) => void>();
    const owner = new Lifetime({
      label: "failed-contribution-retention",
      report() {},
      unjoinedFailure,
    });
    const release = vi.fn<() => void>(() => {
      throw failure;
    });
    const store = new ContributionStore<number>({
      invalidate: (current) => current.publishSnapshot(),
      release,
      report() {},
    });
    const view = createContributionView<number>(
      "point",
      owner.bind({
        owner,
        source: {
          snapshot: () => store.snapshot,
          retain: () => undefined,
          subscribe: (_id: string, listener: () => void) => store.subscribe(listener),
        },
      }),
    );
    const first = view.subscribe(() => undefined);
    const second = view.subscribe(() => undefined);
    first[Symbol.dispose]();
    expect(release).not.toHaveBeenCalled();

    const stopped = owner.stop();
    await expect(stopped).rejects.toMatchObject({ errors: [failure] });
    expect(owner.stop()).toBe(stopped);
    expect(unjoinedFailure).not.toHaveBeenCalled();
    expect(owner.snapshot()).toMatchObject({ cleanups: 1, unresolved: [{ kind: "cleanup" }] });
    await expect(async () => second[Symbol.dispose]()).rejects.toBe(failure);
    expect(release).toHaveBeenCalledOnce();
  },
);
