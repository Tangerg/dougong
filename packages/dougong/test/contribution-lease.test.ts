import { expect, it, vi } from "vitest";
import { expectCollected } from "../../../shared/test-support/garbage";
import {
  createHost,
  definePlugin,
  extensionPoint,
  retainContributions,
  type ChildLifetime,
  type ContributionView,
  type LifetimeContext,
  type RetainedContributions,
} from "../src/index";
const labels = extensionPoint<{ readonly title: string }>("lease/labels");

it("keeps the subscription, offered IDs and acquired leases on the same source", () => {
  let notify!: () => void;
  let value = 1;
  const release = vi.fn<() => void>();
  const source = {
    get: () => ["entry"],
    subscribe(listener: () => void) {
      notify = listener;
      return { [Symbol.dispose]() {} };
    },
    retain(id: string) {
      expect(this).toBe(source);
      expect(id).toBe("entry");
      return { value, [Symbol.dispose]: release };
    },
  };
  using retained = retainContributions(
    source,
    (values) => values.keys(),
    () => undefined,
  );
  source.get = () => ["other"];
  source.retain = () => ({ value: 99, [Symbol.dispose]: release });
  expect(retained.get()).toEqual([1]);
  value = 2;
  notify();
  expect(release).toHaveBeenCalledOnce();
  expect(retained.get()).toEqual([2]);
});

it("publishes the acquired value once and releases each offered ID through its original method", () => {
  const point = extensionPoint<number>("lease/once");
  let reads = 0;
  const release = vi.fn<() => void>();
  const lease = {
    get value() {
      return ++reads;
    },
    [Symbol.dispose]: release,
  };
  const retain = vi.fn<() => typeof lease>(() => lease);
  const replaced = vi.fn<() => void>();
  const offered = ["item", "item"];
  offered[Symbol.iterator] = () => ["other"].values();
  const retained = retainContributions(
    { ...createHost().contributions(point), get: () => offered, retain },
    (values) => {
      expect(values.get("item")).toBe(1);
      (values as Map<string, number>).set("item", 42);
      lease[Symbol.dispose] = replaced;
      return ["item"];
    },
    () => undefined,
  );
  try {
    expect(retained.get()).toEqual([1]);
    expect(reads).toBe(1);
    expect(retain).toHaveBeenCalledOnce();
  } finally {
    retained[Symbol.dispose]();
  }
  expect(release).toHaveBeenCalledOnce();
  expect(replaced).not.toHaveBeenCalled();
});

it("rejects a sparse source snapshot before borrowing any contribution", async () => {
  await using host = await contributingHost();
  await host.start();
  const view = host.contributions(labels);
  const ids = view.get();
  const offered = [...ids];
  offered.length = 2;
  Object.setPrototypeOf(offered, [ids[0], ids[0]]);
  const retain = vi.fn<typeof view.retain>(view.retain);
  using reader = retainContributions(
    { ...view, get: () => offered, retain },
    (values) => values.keys(),
    () => undefined,
  );
  expect(() => reader.get()).toThrow("index 1");
  expect(retain).not.toHaveBeenCalled();
});

it("retires a callback retained by a source that fails to supply a subscription", () => {
  let notify: (() => unknown) | undefined;
  const onChange = vi.fn<() => void>();
  const source = {
    ...createHost().contributions(labels),
    subscribe(listener: () => unknown) {
      notify = listener;
      return {} as Disposable;
    },
  };
  expect(() => retainContributions(source, (values) => values.keys(), onChange)).toThrow(
    "Disposable",
  );
  notify!();
  expect(onChange).not.toHaveBeenCalled();
});

it.each([false, true])("reports an asynchronous lease release when selected is %s", (selected) => {
  const retained = retainContributions(
    {
      ...createHost().contributions(labels),
      get: () => ["item"],
      retain: () => ({ value: { title: "Item" }, [Symbol.dispose]: () => Promise.resolve() }),
    },
    () => (selected ? ["item"] : []),
    () => undefined,
  );
  try {
    if (selected) retained.get();
    const release = selected ? () => retained[Symbol.dispose]() : () => retained.get();
    expect(release).toThrow("Symbol.dispose must be synchronous");
  } finally {
    retained[Symbol.dispose]();
  }
});

it("withdraws a child's subtree before waiting for its retained leases", async () => {
  let child!: ChildLifetime;
  let grandchild!: ChildLifetime;
  let released = false;
  const host = createHost();
  const initial = host.change();
  initial.install("producer", {
    plugin: definePlugin({
      name: "lease.nested",
      setup({ contributions, lifetime }) {
        child = lifetime.child("child");
        grandchild = child.child("grandchild");
        grandchild.defer(() => {
          released = true;
        });
        contributions.add(labels, "title", { title: "Ready" }, grandchild);
      },
    }),
  });
  await host.apply(await host.plan(initial));
  await host.start();
  const view = host.contributions(labels);
  const lease = view.retain(view.get()[0]!)!;
  const snapshots: string[][] = [];
  const observer = view.subscribe(() => {
    snapshots.push([...view.get()]);
  });
  const closing = child[Symbol.asyncDispose]();
  expect(snapshots).toEqual([[]]);
  expect(child[Symbol.asyncDispose]()).toBe(closing);
  expect(() => grandchild.defer(() => undefined)).toThrow("closed");
  await Promise.resolve();
  expect(released).toBe(false);
  lease[Symbol.dispose]();
  await closing;
  expect(released).toBe(true);
  observer[Symbol.dispose]();
  await host.stop();
});

async function contributingHost(onAdopt?: (lifetime: LifetimeContext) => void) {
  const host = createHost();
  const initial = host.change();
  initial.install("producer", {
    plugin: definePlugin({
      name: "lease.producer",
      setup({ contributions, lifetime }) {
        contributions.add(labels, "title", { title: "Ready" });
        onAdopt?.(lifetime);
      },
    }),
  });
  await host.apply(await host.plan(initial));
  return host;
}

it("lends a contribution value synchronously until the lease is released", async () => {
  const host = await contributingHost();
  await host.start();
  const view = host.contributions(labels);
  const [id] = view.get();
  const lease = view.retain(id!)!;
  expect(lease.value).toEqual({ title: "Ready" });
  expect(Object.isFrozen(lease)).toBe(true);

  const removal = host.change();
  removal.remove(host.installation("producer")!);
  const plan = await host.plan(removal);
  await expect(host.apply(plan)).rejects.toMatchObject({ code: "HOST_BUSY" });

  lease[Symbol.dispose]();
  lease[Symbol.dispose]();
  await host.apply(plan);
  expect(view.get()).toEqual([]);
});

it("can select from the last published IDs while their provider is stopping", async () => {
  const host = await contributingHost();
  await host.start();
  const view = host.contributions(labels);
  using reader = retainContributions(
    view,
    (offers) => offers.keys(),
    () => {},
  );
  const observed: unknown[] = [];
  let borrowing: Promise<unknown> | undefined;
  using _subscription = host.diagnostics.subscribe(() => {
    if (host.status !== "stopping" || observed.length) return;
    const [id] = view.get();
    if (!id) return;
    borrowing = view.use(id, (value) => value).catch((error: unknown) => error);
    try {
      observed.push({ id, values: reader.get(), lease: view.retain(id) });
    } catch (error) {
      observed.push(error);
    }
  });
  await host.stop();
  expect(observed).toEqual([{ id: "producer/title", values: [], lease: undefined }]);
  expect(await borrowing).toMatchObject({ code: "CONTRIBUTION_UNAVAILABLE" });
  expect(view.retain("producer/missing")).toBeUndefined();
});

it("refuses to adopt a lease as a resource of any Lifetime", async () => {
  let owner!: LifetimeContext;
  const host = await contributingHost((lifetime) => {
    owner = lifetime;
  });
  await host.start();
  const view = host.contributions(labels);
  const lease = view.retain(view.get()[0]!)!;
  expect(() => owner.use(lease)).toThrow("cannot be adopted");
  lease[Symbol.dispose]();
  await host.stop();
});

it("keeps only selected registration leases and refreshes the same ID after republishing", async () => {
  let replace!: () => void;
  const shared = { title: "same value" };
  const host = createHost();
  const initial = host.change();
  for (const id of ["first", "second"])
    initial.install(id, {
      plugin: definePlugin({
        name: "lease." + id,
        setup({ contributions }) {
          const current = contributions.add(labels, "title", shared);
          if (id === "second")
            replace = () => {
              current[Symbol.dispose]();
              contributions.add(labels, "title", { title: "replacement" });
            };
        },
      }),
    });
  await host.apply(await host.plan(initial));
  await host.start();
  const source = host.contributions(labels);
  const retained = retainContributions(
    source,
    (values) => [...values.keys()].slice(-1),
    () => {},
  );
  const first = retained.get();
  expect(retained.get()).toBe(first);
  expect(first).toEqual([shared]);
  const remove = host.change();
  remove.remove(host.installation("first")!);
  await host.apply(await host.plan(remove));
  expect(retained.get()).toEqual([shared]);
  replace();
  expect(retained.get()).toEqual([{ title: "replacement" }]);
  expect(retained.get()).not.toBe(first);
  retained[Symbol.dispose]();
  await host.stop();
});

it("releases in-flight leases when a selector closes the retained view", async () => {
  const host = await contributingHost();
  await host.start();
  const retained: RetainedContributions<{ readonly title: string }> = retainContributions(
    host.contributions(labels),
    (values) => {
      retained[Symbol.dispose]();
      return values.keys();
    },
    () => undefined,
  );

  let error: unknown;
  try {
    retained.get();
  } catch (failure) {
    error = failure;
  }
  await expect(host.stop()).resolves.toMatchObject({ affectedInstallations: ["producer"] });
  expect(error).toMatchObject({ code: "LIFETIME_DISPOSED" });
});

it("keeps a newer selection when publication reenters the reader", async () => {
  let publish!: () => void;
  const host = createHost();
  const initial = host.change();
  initial.install("producer", {
    plugin: definePlugin({
      name: "lease.publication",
      setup({ contributions }) {
        const contribution = contributions.add(labels, "title", { title: "Before" });
        publish = () => contribution.update({ title: "After" });
      },
    }),
  });
  await host.apply(await host.plan(initial));
  await host.start();
  let published = false;
  let next: ReadonlyArray<{ readonly title: string }> | undefined;
  const retained: RetainedContributions<{ readonly title: string }> = retainContributions(
    host.contributions(labels),
    (values) => {
      if (!published) {
        published = true;
        publish();
      }
      return values.keys();
    },
    () => {
      next = retained.get();
    },
  );
  try {
    expect(() => retained.get()).toThrowError(
      expect.objectContaining({ code: "CONTRIBUTION_UNAVAILABLE" }),
    );
    expect(next).toEqual([{ title: "After" }]);
    expect(retained.get()).toBe(next);
  } finally {
    retained[Symbol.dispose]();
    await host.stop();
  }
});

it("rejects recursive selection and lets the next read select again", async () => {
  const host = await contributingHost();
  await host.start();
  let nested = false;
  const retained: RetainedContributions<{ readonly title: string }> = retainContributions(
    host.contributions(labels),
    (values) => {
      if (!nested) {
        nested = true;
        retained.get();
      }
      return values.keys();
    },
    () => undefined,
  );
  try {
    expect(() => retained.get()).toThrow("while selecting");
    expect(retained.get()).toEqual([{ title: "Ready" }]);
  } finally {
    retained[Symbol.dispose]();
    await host.stop();
  }
});

it.each(["dispose", "publish", "select"] as const)(
  "returns every held lease when a contribution release throws during %s",
  async (phase) => {
    const reports: unknown[] = [];
    let publish!: () => void;
    const host = createHost({
      onError: (error) => {
        reports.push(error);
      },
    });
    const initial = host.change();
    initial.install("producer", {
      plugin: definePlugin({
        name: "lease.release",
        setup({ contributions }) {
          const first = contributions.add(labels, "first", { title: "First" });
          contributions.add(labels, "second", { title: "Second" });
          publish = () => first.update({ title: "Changed" });
        },
      }),
    });
    await host.apply(await host.plan(initial));
    await host.start();
    const source = host.contributions(labels);
    const releaseError = new Error("first release failed");
    const primary = new Error(phase);
    const returned: string[] = [];
    const retained = retainContributions(
      {
        ...source,
        subscribe(listener) {
          const subscription = source.subscribe(listener);
          return {
            [Symbol.dispose]() {
              subscription[Symbol.dispose]();
              if (phase === "dispose") throw primary;
            },
          };
        },
        retain(id) {
          const lease = source.retain(id);
          if (!lease) return undefined;
          return {
            value: lease.value,
            [Symbol.dispose]() {
              returned.push(id);
              lease[Symbol.dispose]();
              if (id === "producer/first") throw releaseError;
            },
          };
        },
      },
      (values) => {
        if (phase === "select") throw primary;
        return values.keys();
      },
      () => undefined,
    );

    const thrown: unknown[] = [];
    try {
      retained.get();
      if (phase === "publish") publish();
      else retained[Symbol.dispose]();
    } catch (error) {
      thrown.push(error);
    }
    retained[Symbol.dispose]();
    expect(returned).toEqual(["producer/first", "producer/second"]);
    await host.stop();
    expect(reports).toEqual(phase === "publish" ? [releaseError] : []);
    const combined = expect.objectContaining({ errors: [primary, releaseError] });
    expect(thrown).toEqual(phase === "publish" ? [] : [combined]);
  },
);

it("reports a change callback that escapes the notification instead of dropping its result", async () => {
  const onError = vi.fn<(error: unknown) => void>();
  const failure = new Error("asynchronous change callback");
  const host = createHost({ onError });
  const initial = host.change();
  initial.install("producer", {
    plugin: definePlugin({
      name: "lease.reported-producer",
      setup({ contributions }) {
        contributions.add(labels, "title", { title: "Ready" });
      },
    }),
  });
  await host.apply(await host.plan(initial));
  await host.start();
  const asynchronous = (async () => {
    throw failure;
  }) as unknown as () => undefined;
  const retained = retainContributions(
    host.contributions(labels),
    (values) => values.keys(),
    asynchronous,
  );
  retained.get();
  const change = host.change();
  change.install("second", {
    plugin: definePlugin({
      name: "lease.second-producer",
      setup({ contributions }) {
        contributions.add(labels, "second", { title: "Second" });
      },
    }),
  });
  await host.apply(await host.plan(change));
  expect(onError).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ message: "Snapshot subscribers must be synchronous" }),
  );
  retained[Symbol.dispose]();
  await host.stop();
});

it("releases the source subscription and application callbacks while the closed handle is retained", async () => {
  function close() {
    const listeners = new Set<() => void>();
    const source: ContributionView<number> = Object.freeze({
      get: () => Object.freeze([]),
      subscribe(listener: () => void) {
        listeners.add(listener);
        listener();
        return {
          [Symbol.dispose]: () => {
            listeners.delete(listener);
          },
        };
      },
      use: () => Promise.reject(new Error("unused")),
      retain: () => {
        throw new Error("unused");
      },
    });
    const select = () => [];
    const onChange = () => undefined;
    const retained = retainContributions(source, select, onChange);
    retained.get();
    retained[Symbol.dispose]();
    expect(listeners.size).toBe(0);
    return {
      retained,
      references: {
        source: new WeakRef(source),
        select: new WeakRef(select),
        listeners: new WeakRef(listeners),
        onChange: new WeakRef(onChange),
      },
    };
  }
  const { retained, references } = close();
  await expectCollected(references);
  expect(() => retained.get()).toThrowError(expect.objectContaining({ code: "LIFETIME_DISPOSED" }));
  retained[Symbol.dispose]();
});

it("invokes selection callbacks without exposing the binding as their receiver", async () => {
  const host = await contributingHost();
  await host.start();
  try {
    const receivers: unknown[] = [];
    using retained = retainContributions(
      host.contributions(labels),
      function (this: unknown, values) {
        receivers.push(this);
        return values.keys();
      },
      function (this: unknown) {
        receivers.push(this);
      },
    );
    expect(retained.get()).toEqual([{ title: "Ready" }]);
    const change = host.change();
    change.install("additional", {
      plugin: definePlugin({
        name: "additional",
        setup({ contributions }) {
          contributions.add(labels, "second", { title: "Second" });
        },
      }),
    });
    await host.apply(await host.plan(change));
    expect(receivers).toEqual([undefined, undefined]);
  } finally {
    await host.stop();
  }
});
