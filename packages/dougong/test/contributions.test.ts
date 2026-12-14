import { expect, it, vi } from "vitest";
import { expectCollected } from "../../../shared/test-support/garbage";
import { ControlledReadable } from "../../../shared/test-support/controlled-readable";
import { installPlugin, stagePlugin } from "../../../shared/test-support/plugins";
import { ContributionRegistry } from "../src/contributions/contribution-registry";
import { Lifetime } from "../src/lifetime/lifetime";
import {
  type ChildLifetime,
  type Contribution,
  type ContributionEntry,
  type ContributionView,
  createHost,
  definePlugin,
  event,
  extensionPoint,
  type LifetimeContext,
  type PluginContext,
  retainContributions,
  type RetainedContribution,
  type RetainedContributions,
} from "../src/index";

const lifetime = () => new Lifetime({ label: "test", report: () => undefined });

const entry = (key: string, installation = "producer"): ContributionEntry => ({
  installation,
  key,
});

const valuesOf = <T>(contributions: ReadonlyArray<RetainedContribution<T>>) =>
  contributions.map(({ value }) => value);

const labels = extensionPoint<{ readonly title: string }>("lease/labels");

it.each(["publish", "close"] as const)(
  "finishes returning held leases before delivering a reentrant %s",
  (action) => {
    const source = new ControlledReadable([entry("first"), entry("second")]);
    const events: string[] = [];
    using reader: RetainedContributions<string> = retainContributions(
      {
        get: () => source.get(),
        subscribe: (listener) => source.subscribe(listener),
        retain: ({ key }) => ({
          value: key,
          [Symbol.dispose]() {
            events.push("release " + key);
            if (key !== "first") return;
            if (action === "close") reader[Symbol.dispose]();
            else {
              source.value = [entry("latest")];
              source.notify();
            }
          },
        }),
      },
      (offered) => offered,
      () => events.push("notify " + valuesOf(reader.get()).join(",")),
    );
    expect(reader.get()).toEqual([
      { ...entry("first"), value: "first" },
      { ...entry("second"), value: "second" },
    ]);
    source.value = [];
    source.notify();
    const releases = ["release first", "release second"];
    expect(events).toEqual(action === "close" ? releases : [...releases, "notify latest"]);
    expect(source.subscriptionsDisposed).toBe(action === "close" ? 1 : 0);
  },
);

it("keeps the subscription, offered entries and acquired leases on the same source", () => {
  let notify!: () => void;
  let value = 1;
  const release = vi.fn<() => void>();
  const source = {
    get: () => [entry("entry")],
    subscribe(listener: () => void) {
      notify = listener;
      return { [Symbol.dispose]() {} };
    },
    retain(offered: ContributionEntry) {
      expect(this).toBe(source);
      expect(offered).toEqual(entry("entry"));
      return { value, [Symbol.dispose]: release };
    },
  };
  using retained = retainContributions(
    source,
    (values) => values,
    () => undefined,
  );
  source.get = () => [entry("other")];
  source.retain = () => ({ value: 99, [Symbol.dispose]: release });
  expect(valuesOf(retained.get())).toEqual([1]);
  value = 2;
  notify();
  expect(release).toHaveBeenCalledOnce();
  expect(valuesOf(retained.get())).toEqual([2]);
});

it("publishes the acquired value once and releases each offered entry through its original method", () => {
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
  const offered = [entry("item"), entry("item")];
  offered[Symbol.iterator] = () => [entry("other")].values();
  const retained = retainContributions(
    { ...createHost().contributions(point), get: () => offered, retain },
    (values) => {
      expect(values).toEqual([{ ...entry("item"), value: 1 }]);
      expect(Object.isFrozen(values)).toBe(true);
      lease[Symbol.dispose] = replaced;
      return values;
    },
    () => undefined,
  );
  try {
    expect(valuesOf(retained.get())).toEqual([1]);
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
  const entries = view.get();
  const offered = [...entries];
  offered.length = 2;
  Object.setPrototypeOf(offered, [entries[0], entries[0]]);
  const retain = vi.fn<typeof view.retain>(view.retain);
  using reader = retainContributions(
    { ...view, get: () => offered, retain },
    (values) => values,
    () => undefined,
  );
  expect(() => reader.get()).toThrow("index 1");
  expect(retain).not.toHaveBeenCalled();
});

it("returns a real lease even when the source fails while exposing its value", async () => {
  const host = await contributingHost();
  await host.start();
  const view = host.contributions(labels);
  const failure = new Error("unreadable value");
  using reader = retainContributions(
    {
      ...view,
      retain(offered) {
        const lease = view.retain(offered)!;
        return {
          get value(): never {
            throw failure;
          },
          [Symbol.dispose]: lease[Symbol.dispose],
        };
      },
    },
    (values) => values,
    () => undefined,
  );
  expect(() => reader.get()).toThrow(failure);
  await expect(host.stop()).resolves.toMatchObject({ affectedInstallations: ["producer"] });
});

it("reports the unavailable contribution using the entry captured for the lookup", async () => {
  const view = createHost().contributions(labels);
  let reads = 0;
  const missing = {
    installation: "producer",
    get key() {
      if (reads++) throw new Error("read twice");
      return "missing";
    },
  };
  await expect(view.use(missing, (value) => value)).rejects.toMatchObject({
    code: "CONTRIBUTION_UNAVAILABLE",
    message: "Contribution 'missing' from Installation 'producer' is not available",
  });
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
  expect(() => retainContributions(source, (values) => values, onChange)).toThrow("Disposable");
  notify!();
  expect(onChange).not.toHaveBeenCalled();
});

it.each([false, true])("reports an asynchronous lease release when selected is %s", (selected) => {
  const retained = retainContributions(
    {
      ...createHost().contributions(labels),
      get: () => [entry("item")],
      retain: () => ({ value: { title: "Item" }, [Symbol.dispose]: () => Promise.resolve() }),
    },
    (values) => (selected ? values : []),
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
  await using host = createHost();
  await installPlugin(
    host,
    {
      name: "lease.nested",
      setup({ contributions, lifetime }) {
        child = lifetime.child("child");
        grandchild = child.child("grandchild");
        grandchild.defer(() => {
          released = true;
        });
        contributions.add(labels, "title", { title: "Ready" }, grandchild);
      },
    },
    "producer",
  );
  await host.start();
  const view = host.contributions(labels);
  const lease = view.retain(view.get()[0]!)!;
  const snapshots: ContributionEntry[][] = [];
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
});

async function contributingHost(onAdopt?: (lifetime: LifetimeContext) => void) {
  const host = createHost();
  await installPlugin(
    host,
    {
      name: "lease.producer",
      setup({ contributions, lifetime }) {
        contributions.add(labels, "title", { title: "Ready" });
        onAdopt?.(lifetime);
      },
    },
    "producer",
  );
  return host;
}

it("lends a contribution value synchronously until the lease is released", async () => {
  const host = await contributingHost();
  await host.start();
  const view = host.contributions(labels);
  const [title] = view.get();
  const lease = view.retain(title!)!;
  const value = new WeakRef(lease.value);
  expect(lease.value).toEqual({ title: "Ready" });
  expect(Object.isFrozen(lease)).toBe(true);

  const removal = host.change();
  removal.remove(host.installation("producer")!);
  const plan = await host.plan(removal);
  await expect(host.apply(plan)).rejects.toMatchObject({ code: "HOST_BUSY" });

  let readDuringRelease: unknown;
  {
    using _subscription = host.diagnostics.subscribe(() => {
      try {
        readDuringRelease = lease.value.title;
      } catch (error) {
        readDuringRelease = error;
      }
    });
    lease[Symbol.dispose]();
  }
  lease[Symbol.dispose]();
  await host.apply(plan);
  expect(view.get()).toEqual([]);
  await expectCollected({ value });
  expect(readDuringRelease).toMatchObject({ code: "LIFETIME_DISPOSED" });
  expect(() => lease.value).toThrowError(expect.objectContaining({ code: "LIFETIME_DISPOSED" }));
});

it("can select from the last published entries while their provider is stopping", async () => {
  const host = await contributingHost();
  await host.start();
  const view = host.contributions(labels);
  using reader = retainContributions(
    view,
    (offers) => offers,
    () => {},
  );
  const observed: unknown[] = [];
  let borrowing: Promise<unknown> | undefined;
  using _subscription = host.diagnostics.subscribe(() => {
    if (host.status !== "stopping" || observed.length) return;
    const [title] = view.get();
    if (!title) return;
    borrowing = view.use(title, (value) => value).catch((error: unknown) => error);
    try {
      observed.push({ title, values: reader.get(), lease: view.retain(title) });
    } catch (error) {
      observed.push(error);
    }
  });
  await host.stop();
  expect(observed).toEqual([{ title: entry("title"), values: [], lease: undefined }]);
  expect(await borrowing).toMatchObject({ code: "CONTRIBUTION_UNAVAILABLE" });
  expect(view.retain(entry("missing", "producer"))).toBeUndefined();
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

it("keeps only selected registration leases and refreshes the same entry after republishing", async () => {
  let replace!: () => void;
  const shared = { title: "same value" };
  await using host = createHost();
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
    (values) => values.slice(-1),
    () => {},
  );
  const first = retained.get();
  expect(retained.get()).toBe(first);
  expect(valuesOf(first)).toEqual([shared]);
  const remove = host.change();
  remove.remove(host.installation("first")!);
  await host.apply(await host.plan(remove));
  expect(valuesOf(retained.get())).toEqual([shared]);
  replace();
  expect(valuesOf(retained.get())).toEqual([{ title: "replacement" }]);
  expect(retained.get()).not.toBe(first);
  retained[Symbol.dispose]();
});

it("releases in-flight leases when a selector closes the retained view", async () => {
  const host = await contributingHost();
  await host.start();
  const retained: RetainedContributions<{ readonly title: string }> = retainContributions(
    host.contributions(labels),
    (values) => {
      retained[Symbol.dispose]();
      return values;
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
  await installPlugin(
    host,
    {
      name: "lease.publication",
      setup({ contributions }) {
        const contribution = contributions.add(labels, "title", { title: "Before" });
        publish = () => contribution.update({ title: "After" });
      },
    },
    "producer",
  );
  await host.start();
  let published = false;
  let next: ReadonlyArray<RetainedContribution<{ readonly title: string }>> | undefined;
  const retained: RetainedContributions<{ readonly title: string }> = retainContributions(
    host.contributions(labels),
    (values) => {
      if (!published) {
        published = true;
        publish();
      }
      return values;
    },
    () => {
      next = retained.get();
    },
  );
  try {
    expect(() => retained.get()).toThrowError(
      expect.objectContaining({ code: "CONTRIBUTION_UNAVAILABLE" }),
    );
    expect(valuesOf(next!)).toEqual([{ title: "After" }]);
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
      return values;
    },
    () => undefined,
  );
  try {
    expect(() => retained.get()).toThrow("while selecting");
    expect(valuesOf(retained.get())).toEqual([{ title: "Ready" }]);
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
    await installPlugin(
      host,
      {
        name: "lease.release",
        setup({ contributions }) {
          const first = contributions.add(labels, "first", { title: "First" });
          contributions.add(labels, "second", { title: "Second" });
          publish = () => first.update({ title: "Changed" });
        },
      },
      "producer",
    );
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
        retain(offered) {
          const lease = source.retain(offered);
          if (!lease) return undefined;
          return {
            value: lease.value,
            [Symbol.dispose]() {
              returned.push(offered.key);
              lease[Symbol.dispose]();
              if (offered.key === "first") throw releaseError;
            },
          };
        },
      },
      (values) => {
        if (phase === "select") throw primary;
        return values;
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
    expect(returned).toEqual(["first", "second"]);
    await host.stop();
    expect(reports).toEqual(phase === "publish" ? [releaseError] : []);
    const combined = expect.objectContaining({ errors: [primary, releaseError] });
    expect(thrown).toEqual(phase === "publish" ? [] : [combined]);
  },
);

it("reports a change callback that escapes the notification instead of dropping its result", async () => {
  const onError = vi.fn<(error: unknown) => void>();
  const failure = new Error("asynchronous change callback");
  await using host = createHost({ onError });
  await installPlugin(
    host,
    {
      name: "lease.reported-producer",
      setup({ contributions }) {
        contributions.add(labels, "title", { title: "Ready" });
      },
    },
    "producer",
  );
  await host.start();
  const asynchronous = (async () => {
    throw failure;
  }) as unknown as () => undefined;
  const retained = retainContributions(
    host.contributions(labels),
    (values) => values,
    asynchronous,
  );
  retained.get();
  await installPlugin(
    host,
    {
      name: "lease.second-producer",
      setup({ contributions }) {
        contributions.add(labels, "second", { title: "Second" });
      },
    },
    "second",
  );
  expect(onError).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ message: "Snapshot subscribers must be synchronous" }),
  );
  retained[Symbol.dispose]();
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
        return values;
      },
      function (this: unknown) {
        receivers.push(this);
      },
    );
    expect(valuesOf(retained.get())).toEqual([{ title: "Ready" }]);
    await installPlugin(host, {
      name: "additional",
      setup({ contributions }) {
        contributions.add(labels, "second", { title: "Second" });
      },
    });
    expect(receivers).toEqual([undefined, undefined]);
  } finally {
    await host.stop();
  }
});

it.each(["left", "right"])(
  "publishes the whole contribution batch before notifying %s",
  async (side) => {
    const left = extensionPoint<number>("boundary.commit-left");
    const right = extensionPoint<number>("boundary.commit-right");
    const declaration = (value: number) =>
      definePlugin({
        name: "boundary.commit",
        setup(context) {
          context.contributions.add(left, "value", value);
          context.contributions.add(right, "value", value * 2);
          if (value < 0) throw new Error("activation failed");
        },
      });
    const host = createHost();
    const initial = host.change();
    initial.install("owner", { plugin: declaration(1) });
    await host.apply(await host.plan(initial));
    const installation = host.installation("owner")!;
    const leftView = host.contributions(left);
    const rightView = host.contributions(right);
    const seen: number[][][] = [];
    const readings: Promise<unknown>[] = [];
    using _subscription = (side === "left" ? leftView : rightView).subscribe(() => {
      const pair: number[][] = [[], []];
      seen.push(pair);
      for (const [index, view] of [leftView, rightView].entries()) {
        for (const offered of view.get())
          readings.push(
            view.use(offered, (value) => {
              pair[index]!.push(value);
            }),
          );
      }
    });
    await host.start();
    const update = host.change();
    update.replace(installation, { plugin: declaration(2) });
    await host.apply(await host.plan(update));
    const failure = host.change();
    failure.replace(installation, { plugin: declaration(-1) });
    await expect(host.apply(await host.plan(failure))).rejects.toMatchObject({
      details: { outcome: "restored" },
      cause: { message: "activation failed" },
    });
    await host.stop();
    await Promise.all(readings);
    expect(seen).toEqual([
      [[1], [2]],
      [[2], [4]],
      [[2], [4]],
      [[], []],
    ]);
  },
);

it("publishes child contribution entries in committed order even when all values are undefined", async () => {
  const point = extensionPoint<undefined>("boundary.items");
  const declaration = (first: string, second: string) =>
    definePlugin({
      name: "items",
      setup({ contributions, lifetime }) {
        contributions.add(point, first, undefined);
        contributions.add(point, second, undefined, lifetime.child("outer").child("leaf"));
      },
    });
  await using host = createHost();
  const initial = host.change();
  initial.install("owner", { plugin: declaration("first", "second") });
  await host.apply(await host.plan(initial));
  const view = host.contributions(point);
  const committed: ReadonlyArray<ContributionEntry>[] = [];
  using _subscription = view.subscribe(() => {
    committed.push(view.get());
  });
  await host.start();
  const change = host.change();
  change.replace(host.installation("owner")!, { plugin: declaration("second", "first") });
  await host.apply(await host.plan(change));
  expect(committed).toEqual([
    [entry("first", "owner"), entry("second", "owner")],
    [entry("second", "owner"), entry("first", "owner")],
  ]);
  expect(await view.use(entry("second", "owner"), (value) => value)).toBeUndefined();
});

it("closes incoming subscriptions before diagnostics can reenter shutdown", async () => {
  const items = extensionPoint<number>("boundary.diagnostic-items");
  const notice = event<void>("boundary.diagnostic-event");
  let item!: Contribution<number>;
  const listener = vi.fn<() => void>();
  await using host = createHost();
  const initial = host.change();
  stagePlugin(
    initial,
    {
      name: "boundary.source",
      setup(context) {
        item = context.contributions.add(items, "value", 0);
      },
    },
    "source",
  );
  stagePlugin(
    initial,
    {
      name: "boundary.reader",
      requires: { items },
      setup(context) {
        context.events.on(notice, () => undefined);
        context.dependencies.items.subscribe(listener);
      },
    },
    "reader",
  );
  await host.apply(await host.plan(initial));
  const owner = host.installation("reader")!;
  await host.start();
  listener.mockClear();
  let value = 0;
  using subscription = host.diagnostics.subscribe(() => {
    if (owner.status === "changing") item.update(++value);
  });
  const change = host.change();
  change.remove(owner);
  await host.apply(await host.plan(change));
  expect(value).toBeGreaterThan(0);
  expect(listener).not.toHaveBeenCalled();
  subscription[Symbol.dispose]();
});

it("validates a contribution callback before looking up the contribution", async () => {
  const host = createHost();
  const view = host.contributions(extensionPoint<number>("boundary.callback"));
  await expect(view.use(entry("missing"), 1 as never)).rejects.toThrowError(
    new TypeError("Contribution callback must be a function"),
  );
});

it("publishes executable contribution values at the same boundary as their collection", async () => {
  const point = extensionPoint<() => number>("authority/actions");
  const gate = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  let retainedContext!: PluginContext<{}>;
  const host = createHost();
  await installPlugin(host, {
    name: "owner",
    setup(context) {
      retainedContext = context;
    },
  });
  await host.start();
  const first = () => 1;
  const next = () => 2;
  const view = host.contributions(point);
  const change = host.change();
  stagePlugin(change, {
    name: "slow",
    async setup() {
      entered.resolve();
      await gate.promise;
    },
  });
  const existing = retainedContext.contributions.add(point, "existing", first);
  retainedContext.contributions.add(point, "stable", first);
  const retiring = retainedContext.contributions.add(point, "retiring", first);
  const updating = host.apply(await host.plan(change));
  await entered.promise;
  try {
    existing.update(next);
    retiring[Symbol.dispose]();
    const transient = retainedContext.contributions.add(point, "transient", next);
    transient[Symbol.dispose]();
    retainedContext.contributions.add(point, "new", next);
    retainedContext.contributions.add(point, "retiring", next);
    expect(view.get()).toEqual(
      ["existing", "stable", "retiring"].map((key) => entry(key, "owner")),
    );
    expect(await view.use(entry("existing", "owner"), (action) => action())).toBe(1);
    expect(await view.use(entry("stable", "owner"), (action) => action())).toBe(1);
    await expect(view.use(entry("new", "owner"), (action) => action())).rejects.toMatchObject({
      code: "CONTRIBUTION_UNAVAILABLE",
    });
    expect(view.retain(entry("retiring", "owner"))).toBeUndefined();
  } finally {
    gate.resolve();
    await updating;
    try {
      expect(view.get()).toEqual(
        ["existing", "stable", "new", "retiring"].map((key) => entry(key, "owner")),
      );
      expect(await view.use(entry("existing", "owner"), (action) => action())).toBe(2);
      expect(await view.use(entry("new", "owner"), (action) => action())).toBe(2);
      expect(await view.use(entry("retiring", "owner"), (action) => action())).toBe(2);
    } finally {
      await host.stop();
    }
  }
});

it("drops an updated value while its contribution and Host are still live", async () => {
  const point = extensionPoint<object>("authority/updated");
  let initial!: WeakRef<object>;
  let handle!: Contribution<object>;
  await using host = createHost();
  await installPlugin(host, {
    name: "owner",
    setup({ contributions }) {
      const value = {};
      initial = new WeakRef(value);
      handle = contributions.add(point, "item", value);
    },
  });
  await host.start();
  const current = {};
  handle.update(current);
  await expectCollected({ initial });
  expect(await host.contributions(point).use(entry("item", "owner"), (value) => value)).toBe(
    current,
  );
});

it("publishes setup updates, rejects a duplicate key and keeps a withdrawn handle away from its successor", async () => {
  const point = extensionPoint<number>("authority/claims");
  let add!: (value: number) => Contribution<number>;
  await using host = createHost();
  await installPlugin(host, {
    name: "owner",
    setup({ contributions }) {
      add = (value) => contributions.add(point, "item", value);
      contributions.add(point, "draft", 1).update(2);
    },
  });
  await host.start();
  const first = add(1);
  expect(() => add(2)).toThrow("Duplicate contribution 'item' from Installation 'owner'");
  const view = host.contributions(point);
  const listener = vi.fn<() => void>();
  const subscription = view.subscribe(listener);
  using _duplicate = view.subscribe(listener);
  first[Symbol.dispose]();
  expect(listener).toHaveBeenCalledTimes(2);
  const second = add(2);
  expect(() => first.update(3)).toThrow(
    "Contribution 'item' from Installation 'owner' has been disposed",
  );
  first[Symbol.dispose]();
  subscription[Symbol.dispose]();
  second.update(4);
  expect(listener).toHaveBeenCalledTimes(5);
  expect(await view.use(entry("item", "owner"), (value) => value)).toBe(4);
  expect(await view.use(entry("draft", "owner"), (value) => value)).toBe(2);
});

it("binds a detached public contribution updater to its original entry", async () => {
  const point = extensionPoint<number>("authority/detached");
  let update!: (value: number) => void;
  const host = createHost();
  await installPlugin(host, {
    name: "owner",
    setup({ contributions }) {
      ({ update } = contributions.add(point, "one", 1));
    },
  });
  try {
    await host.start();
    update(2);
    expect(await host.contributions(point).use(entry("one", "owner"), (value) => value)).toBe(2);
  } finally {
    await host.stop();
  }
  expect(() => update(3)).toThrow("disposed");
});

it("retains only ordered entries in a snapshot when an executable contribution is replaced or removed", async () => {
  const token = extensionPoint<() => string>("authority/snapshot");
  let retainedContext!: PluginContext<{}>;
  const host = createHost();
  await installPlugin(host, {
    name: "owner",
    setup(context) {
      retainedContext = context;
    },
  });
  await host.start();
  const view = host.contributions(token);
  const run = () => "first";
  const contribution = retainedContext.contributions.add(token, "run", run);
  const before = view.get();
  contribution.update(run);
  expect(view.get()).toBe(before);
  contribution.update(() => "second");
  const after = view.get();
  expect(Object.isFrozen(before)).toBe(true);
  expect(before).toEqual([entry("run", "owner")]);
  expect(after).not.toBe(before);
  expect(after).toEqual(before);
  expect(await view.use(before[0]!, (invoke) => invoke())).toBe("second");
  await host.stop();
  expect(view.get()).toEqual([]);
  expect(before).toEqual([entry("run", "owner")]);
  await expect(view.use(before[0]!, (invoke) => invoke())).rejects.toMatchObject({
    code: "CONTRIBUTION_UNAVAILABLE",
  });
});

it("publishes dynamic contribution membership and Lifetime ownership before notifying either view", async () => {
  const point = extensionPoint<number>("items");
  let add!: () => Contribution<number>;
  await using host = createHost();
  await installPlugin(host, {
    name: "owner",
    setup({ contributions }) {
      add = () => contributions.add(point, "item", 1);
    },
  });
  await host.start();
  const items = host.contributions(point);
  const seen: Array<readonly [number, number]> = [];
  const observe = () => {
    const { lifetime } = host.diagnostics.get().installations[0]!;
    seen.push([lifetime!.publications, items.get().length]);
  };
  using _diagnostics = host.diagnostics.subscribe(observe);
  using _items = items.subscribe(observe);
  const contribution = add();
  contribution[Symbol.dispose]();
  expect(seen).toContainEqual([1, 1]);
  expect(seen).toContainEqual([0, 0]);
  for (const [publications, members] of seen) expect(publications).toBe(members);
});

it("closes contribution views with their owning lifetime", async () => {
  const owner = lifetime();
  const registry = new ContributionRegistry(() => undefined);
  const view = registry.store("view").view(owner);
  expect(view.get().length).toBe(0);
  await owner.stop();
  const closed = expect.objectContaining({ code: "LIFETIME_DISPOSED" });
  expect(() => view.get()).toThrowError(closed);
  expect(() => view.subscribe(() => undefined)).toThrowError(closed);
  await expect(view.use(entry("item", "owner"), (value) => value)).rejects.toMatchObject({
    code: "LIFETIME_DISPOSED",
  });
});

it("settles apply only after contribution publication and coalesces a complete batch", async () => {
  const items = extensionPoint<string>("batch");
  await using host = createHost();
  await host.start();
  const view = host.contributions(items);
  const sizes: number[] = [];
  view.subscribe(() => {
    sizes.push(view.get().length);
  });
  const change = host.change();
  const group = change.group("batch");
  for (const id of ["first", "second"])
    change.install(
      id,
      {
        plugin: definePlugin({
          name: id,
          setup({ contributions }) {
            contributions.add(items, "shared", id);
          },
        }),
      },
      group,
    );
  await host.apply(await host.plan(change));
  expect(
    await Promise.all(view.get().map((offered) => view.use(offered, (value) => value))),
  ).toEqual(["first", "second"]);
  expect(sizes).toEqual([2]);
});

it("keeps contributions whose Installation and key join to the same text distinct", async () => {
  const owner = lifetime();
  const registry = new ContributionRegistry(() => undefined);
  const token = extensionPoint<number>("keys");
  registry.scope(owner, "owner:1").add(token, "nested:2/item", 1);
  registry.scope(owner, "owner:1/nested:2").add(token, "item", 2);
  owner.publish();
  const store = registry.store<number>(token.id);
  const entries = store.snapshot.get();
  expect(entries).toEqual([entry("nested:2/item", "owner:1"), entry("item", "owner:1/nested:2")]);
  expect(
    await Promise.all(entries.map((offered) => store.hostView().use(offered, (value) => value))),
  ).toEqual([1, 2]);
  await owner.stop();
});
