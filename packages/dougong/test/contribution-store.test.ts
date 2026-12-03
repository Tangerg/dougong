import { describe, expect, it, vi } from "vitest";
import { expectCollected } from "../../../tooling/testing/garbage";
import { extensionPoint } from "../src/contracts/contracts";
import { ContributionRegistry } from "../src/contributions/contribution-registry";
import { ContributionStore } from "../src/contributions/contribution-store";
import { Lifetime } from "../src/lifetime/lifetime";
import type { Disposable } from "../src/contracts/resource";

const owner = () => new Lifetime({ label: "owner", report: () => undefined });

function createStore<T>() {
  return new ContributionStore<T>(
    { invalidate: (store) => store.publishSnapshot(), release: () => undefined },
    () => undefined,
  );
}

function captureFailure(callback: () => void): unknown {
  try {
    callback();
  } catch (error) {
    return error;
  }
  return undefined;
}

describe("ContributionStore invariants", () => {
  it("rejects duplicate claims and keeps a withdrawn handle from mutating its successor", async () => {
    const store = createStore<number>();
    const lifetime = owner();
    const view = store.view(lifetime);
    const first = store.stage("owner/item", 1, lifetime, () => undefined);
    expect(() => store.stage("owner/item", 2, lifetime, () => undefined)).toThrow(
      "Duplicate contribution 'owner/item'",
    );
    lifetime.publish();
    expect(await view.use("owner/item", (value) => value)).toBe(1);
    first[Symbol.dispose]();
    store.stage("owner/item", 2, lifetime, () => undefined);
    expect(() => first.update(3)).toThrow("Contribution 'owner/item' has been disposed");
    first[Symbol.dispose]();
    expect(await view.use("owner/item", (value) => value)).toBe(2);
    await lifetime.stop();
  });

  it("projects only published claims and borrows the current published value", async () => {
    const store = createStore<number>();
    const lifetime = owner();
    const contribution = store.stage("owner/item", 1, lifetime, () => undefined);
    contribution.update(2);
    expect(store.snapshot.get().length).toBe(0);
    lifetime.publish();
    expect(await store.use("owner/item", (value) => value)).toBe(2);
    contribution.update(1);
    expect(await store.use("owner/item", (value) => value)).toBe(1);
    lifetime.publish();
    expect(await store.use("owner/item", (value) => value)).toBe(1);
    await lifetime.stop();
  });

  it("keeps duplicate listener functions as independent subscriptions", async () => {
    const store = createStore<number>();
    const lifetime = owner();
    const contribution = store.stage("owner/item", 1, lifetime, () => undefined);
    let notifications = 0;
    const listener = () => {
      notifications++;
    };
    const view = store.view(lifetime);
    const first = view.subscribe(listener);
    const second = view.subscribe(listener);
    lifetime.publish();
    expect(notifications).toBe(2);
    first[Symbol.dispose]();
    contribution.update(2);
    expect(notifications).toBe(3);
    second[Symbol.dispose]();
    contribution.update(3);
    expect(notifications).toBe(3);
    await lifetime.stop();
  });

  it("commits publication state before notifying reentrant subscribers", async () => {
    let releases = 0;
    const store = new ContributionStore<number>(
      {
        invalidate: (current) => current.publishSnapshot(),
        release: () => {
          releases++;
        },
      },
      () => undefined,
    );
    const lifetime = owner();
    const contribution = store.stage("owner/item", 1, lifetime, () => undefined);
    let subscription!: Disposable;
    subscription = store.view(lifetime).subscribe(() => {
      contribution[Symbol.dispose]();
      subscription[Symbol.dispose]();
    });
    lifetime.publish();
    expect(store.snapshot.get().length).toBe(0);
    expect(releases).toBe(0);
    subscription[Symbol.dispose]();
    await lifetime.stop();
    expect(releases).toBe(1);
  });

  it("keeps publication committed and surfaces a failing reporter once", async () => {
    const terminalReports: Array<() => void> = [];
    vi.spyOn(globalThis, "queueMicrotask").mockImplementation((callback) => {
      terminalReports.push(callback);
    });
    const subscriberFailure = new Error("subscriber failed");
    const reporterFailure = new Error("reporter failed");
    const report = vi.fn<(error: unknown) => never>(() => {
      throw reporterFailure;
    });
    const store = new ContributionStore<number>(
      { invalidate: (current) => current.publishSnapshot(), release: () => undefined },
      report,
    );
    const lifetime = owner();
    const contribution = store.stage("owner/item", 1, lifetime, () => undefined);
    const subscription = store.view(lifetime).subscribe(() => {
      throw subscriberFailure;
    });
    lifetime.publish();
    expect(report).toHaveBeenCalledExactlyOnceWith(subscriberFailure);
    expect(terminalReports).toHaveLength(1);
    expect(captureFailure(terminalReports[0]!)).toMatchObject({
      errors: [subscriberFailure, reporterFailure],
    });
    subscription[Symbol.dispose]();
    contribution.update(2);
    expect(await store.use("owner/item", (value) => value)).toBe(2);
    await lifetime.stop();
  });

  it("publishes every invalidated Store before surfacing its reporter failures", async () => {
    const terminalReports: Array<() => void> = [];
    vi.spyOn(globalThis, "queueMicrotask").mockImplementation((callback) => {
      terminalReports.push(callback);
    });
    const firstFailure = new Error("first subscriber failed");
    const secondFailure = new Error("second subscriber failed");
    const reporterFailure = new Error("reporter failed");
    const report = vi.fn<(error: unknown) => never>(() => {
      throw reporterFailure;
    });
    const registry = new ContributionRegistry(report);
    const firstStore = registry.store<number>(extensionPoint("contribution/batch-first"));
    const secondStore = registry.store<number>(extensionPoint("contribution/batch-second"));
    const lifetime = owner();
    const firstSubscription = firstStore.view(lifetime).subscribe(() => {
      throw firstFailure;
    });
    const secondSubscription = secondStore.view(lifetime).subscribe(() => {
      throw secondFailure;
    });
    firstStore.stage("owner/item", 1, lifetime, () => undefined);
    secondStore.stage("owner/item", 2, lifetime, () => undefined);
    registry.beginBatch();
    lifetime.publish();
    registry.endBatch();
    expect(await firstStore.use("owner/item", (value) => value)).toBe(1);
    expect(await secondStore.use("owner/item", (value) => value)).toBe(2);
    expect(report).toHaveBeenCalledTimes(2);
    expect(terminalReports.map(captureFailure)).toMatchObject([
      { errors: [firstFailure, reporterFailure] },
      { errors: [secondFailure, reporterFailure] },
    ]);
    firstSubscription[Symbol.dispose]();
    secondSubscription[Symbol.dispose]();
    await lifetime.stop();
  });

  it("publishes changed iteration order even when each key keeps its value", async () => {
    const registry = new ContributionRegistry(() => undefined);
    const store = registry.store<number>(extensionPoint("contribution/reordered"));
    const lifetime = owner();
    const view = store.hostView();
    const first = store.stage("owner/first", 1, lifetime, () => undefined);
    store.stage("owner/second", 2, lifetime, () => undefined);
    lifetime.publish();
    const before = view.get();
    const seen: string[][] = [];
    const subscription = view.subscribe(() => {
      seen.push([...view.get()]);
    });
    registry.beginBatch();
    first[Symbol.dispose]();
    store.stage("owner/first", 1, lifetime, () => undefined);
    registry.endBatch();
    expect([...view.get()]).toEqual(["owner/second", "owner/first"]);
    expect(view.get()).not.toBe(before);
    expect(seen).toEqual([["owner/second", "owner/first"]]);
    subscription[Symbol.dispose]();
    await lifetime.stop();
  });

  it("releases a Store whose only claim was rejected and keeps one with a claim", async () => {
    const registry = new ContributionRegistry(() => undefined);
    const rejected = extensionPoint<number>("contribution/rejected");
    const claimed = extensionPoint<number>("contribution/claimed");
    const lifetime = owner();
    const unused = registry.store(rejected);
    expect(() =>
      unused.stage("owner/item", 1, lifetime, () => {
        throw new TypeError("conflicting Contract kind");
      }),
    ).toThrow(TypeError);
    expect(registry.store(rejected)).not.toBe(unused);
    const held = registry.store(claimed);
    const claim = held.stage("owner/item", 1, lifetime, () => undefined);
    expect(() => held.stage("owner/item", 2, lifetime, () => undefined)).toThrow(TypeError);
    expect(registry.store(claimed)).toBe(held);
    claim[Symbol.dispose]();
    expect(registry.store(claimed)).not.toBe(held);
    await lifetime.stop();
  });

  it("retains a withdrawal failure without retaining the removed value through its handle", async () => {
    const failure = new Error("withdrawal failed");
    function withdraw() {
      let fail = false;
      const store = new ContributionStore<object>(
        {
          invalidate(current) {
            if (fail) throw failure;
            current.publishSnapshot();
          },
          release() {},
        },
        () => undefined,
      );
      const lifetime = owner();
      const value = {};
      const handle = store.stage("owner/item", value, lifetime, () => undefined);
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

  it("releases its notification reporter when its last view is sealed", async () => {
    function createRetainedStore() {
      const reporter = { report() {} };
      const store = new ContributionStore<number>(
        { invalidate: (current) => current.publishSnapshot(), release: () => undefined },
        reporter.report.bind(reporter),
      );
      const view = store.hostView();
      store.sealHostView();
      return { store, view, reporter: new WeakRef(reporter) };
    }

    const retained = createRetainedStore();
    await expectCollected({ reporter: retained.reporter });
    expect(retained.store.snapshot.get()).toEqual([]);
    expect(retained.view.get()).toEqual([]);
  });
});
