import { expect, it } from "vitest";
import {
  createHost,
  createResourceAuthority,
  definePlugin,
  extensionPoint,
  type ChildLifetime,
  type LifetimeContext,
} from "../src/index";

const resourceAuthority = createResourceAuthority();
const labels = extensionPoint<{ readonly title: string }>("lease/labels");

it("withdraws a child's subtree before waiting for its retained leases", async () => {
  let child!: ChildLifetime;
  let grandchild!: ChildLifetime;
  let released = false;
  const host = createHost({
    resourceAuthority,
    installations: [
      {
        id: "producer",
        plugin: definePlugin({
          name: "lease.nested",
          setup({ contributions, lifetime }) {
            child = lifetime.child("child");
            grandchild = child.child("grandchild");
            grandchild.defer(() => {
              released = true;
            });
            contributions.add(labels, "title", { title: "Ready" }, { lifetime: grandchild });
          },
        }),
      },
    ],
  });
  await host.start();
  const view = host.contributions(labels);
  const lease = view.retain(view.get()[0]!);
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

function contributingHost(onAdopt?: (lifetime: LifetimeContext) => void) {
  return createHost({
    resourceAuthority,
    installations: [
      {
        id: "producer",
        plugin: definePlugin({
          name: "lease.producer",
          setup({ contributions, lifetime }) {
            contributions.add(labels, "title", { title: "Ready" });
            onAdopt?.(lifetime);
          },
        }),
      },
    ],
  });
}

it("lends a contribution value synchronously until the lease is released", async () => {
  const host = contributingHost();
  await host.start();
  const view = host.contributions(labels);
  const [id] = view.get();
  const lease = view.retain(id!);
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

it("rejects a lease for an unpublished contribution without holding its owner", async () => {
  const host = contributingHost();
  await host.start();
  const view = host.contributions(labels);
  expect(() => view.retain("producer/missing")).toThrowError(
    expect.objectContaining({ code: "CONTRIBUTION_UNAVAILABLE" }),
  );
  await host.stop();
});

it("refuses to adopt a lease as a resource of any Lifetime", async () => {
  let owner!: LifetimeContext;
  const host = contributingHost((lifetime) => {
    owner = lifetime;
  });
  await host.start();
  const view = host.contributions(labels);
  const lease = view.retain(view.get()[0]!);
  expect(() => owner.use(lease)).toThrow("cannot be adopted");
  lease[Symbol.dispose]();
  await host.stop();
});
