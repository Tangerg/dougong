import { expect, it, vi } from "vitest";
import { installPlugin, stagePlugin } from "../../../shared/test-support/plugins";
import type { Event } from "../src/contracts/contracts";
import { EventHub } from "../src/events/event-hub";
import {
  type ChildLifetime,
  createHost,
  definePlugin,
  event,
  extensionPoint,
  type PluginContext,
  service,
} from "../src/index";
import { Lifetime } from "../src/lifetime/lifetime";

const lifetime = (report: (error: unknown) => void = () => undefined) =>
  new Lifetime({ label: "test", report });

it("closes all descendant event entrances before cancellation and while tasks settle", async () => {
  const ping = event<void>("boundary.ping");
  const items = extensionPoint<number>("boundary.items");
  const blocked = Promise.withResolvers<void>();
  const aborted = Promise.withResolvers<void>();
  let parent!: ChildLifetime;
  let child!: ChildLifetime;
  let emit!: () => Promise<void>;
  const heard = vi.fn<() => void>();
  const host = createHost();
  const initial = host.change();
  stagePlugin(
    initial,
    {
      name: "boundary.owner",
      setup(context) {
        parent = context.lifetime.child("parent");
        child = parent.child("child").child("grandchild");
        context.events.on(ping, heard, child);
        context.contributions.add(items, "item", 1, child);
        parent.spawn((signal) => {
          signal.addEventListener(
            "abort",
            () => {
              void emit();
              aborted.resolve();
            },
            { once: true },
          );
          return blocked.promise;
        });
      },
    },
    "owner",
  );
  stagePlugin(
    initial,
    {
      name: "boundary.emitter",
      setup(context) {
        emit = () => context.events.emit(ping);
      },
    },
    "emitter",
  );
  await host.apply(await host.plan(initial));
  await host.start();
  const stopping = parent[Symbol.asyncDispose]();
  try {
    await emit();
    await aborted.promise;
    await emit();
    expect(heard).not.toHaveBeenCalled();
    expect(host.contributions(items).get().length).toBe(0);
    expect(() => child.defer(() => undefined)).toThrow("closed");
  } finally {
    blocked.resolve();
    await stopping;
    await host.stop();
  }
});

it("does not grant Event listeners the hub, root Lifetime, or detach authority as their receiver", async () => {
  const notice = event<void>("authority/notice");
  let retainedContext!: PluginContext<{}>;
  let receiver: unknown = null;
  await using host = createHost();
  await installPlugin(host, {
    name: "owner",
    setup(context) {
      retainedContext = context;
      context.events.on(notice, function (this: unknown) {
        receiver = this;
      });
    },
  });
  await host.start();
  await retainedContext.events.emit(notice);
  expect(receiver).toBeUndefined();
});

it("broadcasts to available owners while a sealed listener waits for its dependent to stop", async () => {
  const notice = event<void>("notice");
  const value = service<number>("value");
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const sealed = vi.fn<() => void>();
  const available = vi.fn<() => void>();
  let emit!: () => Promise<void>;
  const host = createHost();
  const initial = host.change();
  stagePlugin(initial, {
    name: "listener",
    provides: { value },
    setup({ events }) {
      events.on(notice, sealed);
      return { value: 1 };
    },
  });
  stagePlugin(initial, {
    name: "dependent",
    requires: { value },
    setup({ lifetime }) {
      lifetime.defer(() => {
        entered.resolve();
        return resume.promise;
      });
    },
  });
  stagePlugin(initial, {
    name: "unrelated",
    setup({ events }) {
      events.on(notice, available);
      emit = () => events.emit(notice);
    },
  });
  await host.apply(await host.plan(initial));
  await host.start();
  const change = host.change();
  change.remove(host.installation("listener")!);
  change.remove(host.installation("dependent")!);
  const removing = host.apply(await host.plan(change));
  try {
    await entered.promise;
    await emit();
    expect(sealed).not.toHaveBeenCalled();
    expect(available).toHaveBeenCalledOnce();
  } finally {
    resume.resolve();
    await removing;
    await host.stop();
  }
});

it("rejects unissued owners before either publication can escape to the root", async () => {
  const notice = event<void>("notice");
  const point = extensionPoint<number>("items");
  await using host = createHost();
  const initial = host.change();
  initial.install("owner", {
    plugin: definePlugin({
      name: "owner",
      setup({ lifetime, events, contributions }) {
        const child = lifetime.child("session");
        for (const owner of [{ lifetime: child }, { ...child }, null]) {
          expect(() => events.on(notice, () => undefined, owner as never)).toThrow(TypeError);
          expect(() => contributions.add(point, "item", 1, owner as never)).toThrow(TypeError);
        }
      },
    }),
  });
  await host.apply(await host.plan(initial));
  await host.start();
  expect(host.diagnostics.get().installations[0]!.lifetime!.publications).toBe(0);
});

it("keeps an event receiver alive until its handler finishes", async () => {
  const owner = lifetime();
  const hub = new EventHub();
  const pending = Promise.withResolvers<void>();
  let released = false;
  owner.defer(() => {
    released = true;
  });
  hub.stage(
    "work",
    async () => {
      await pending.promise;
      expect(released).toBe(false);
    },
    owner,
  );
  owner.publish();
  const delivery = hub.emit("work", undefined);
  expect(owner.busy).toBe(true);
  pending.resolve();
  await delivery;
  await owner.stop();
  expect(released).toBe(true);
});

it("does not publish candidate listeners and rejects candidate emission", async () => {
  const owner = lifetime();
  const hub = new EventHub();
  const notice = event<void>("candidate");
  const events = hub.scope(owner, () => undefined);
  const listener = vi.fn<() => void>();
  events.on(notice, listener);
  await hub.emit(notice.id, undefined);
  expect(listener).not.toHaveBeenCalled();
  await expect(events.emit(notice)).rejects.toMatchObject({ code: "EVENT_BEFORE_COMMIT" });
  owner.publish();
  await events.emit(notice);
  expect(listener).toHaveBeenCalledOnce();
  await owner.stop();
  await expect(events.emit(notice)).rejects.toMatchObject({ code: "LIFETIME_DISPOSED" });
});

it("checks the event scope after the token's getters run", async () => {
  const sealing = (owner: Lifetime) =>
    ({
      kind: "event",
      get id() {
        owner.block();
        return "sealing";
      },
    }) as Event<void>;
  const hub = new EventHub();
  const receiver = lifetime();
  receiver.publish();
  const listener = vi.fn<() => void>();
  hub.scope(receiver, () => undefined).on(event<void>("sealing"), listener);
  const emitter = lifetime();
  emitter.publish();
  await expect(hub.scope(emitter, () => undefined).emit(sealing(emitter))).rejects.toMatchObject({
    code: "LIFETIME_DISPOSED",
  });
  expect(listener).not.toHaveBeenCalled();
  const subscriber = lifetime();
  expect(() =>
    hub.scope(subscriber, () => undefined).on(sealing(subscriber), listener),
  ).toThrowError(expect.objectContaining({ code: "LIFETIME_DISPOSED" }));
  await Promise.all([receiver.stop(), emitter.stop(), subscriber.stop()]);
});

it("validates the emitted token before rejecting candidate emission", async () => {
  const owner = lifetime();
  const events = new EventHub().scope(owner, () => undefined);
  const mistaken = service<void>("mistaken-event") as unknown as Event<void>;
  await expect(events.emit(mistaken)).rejects.toThrow(TypeError);
  await owner.stop();
});

it("attributes explicit child event ownership to the child borrow", async () => {
  const owner = lifetime();
  const child = owner.handle.child("session");
  const hub = new EventHub();
  const notice = event<void>("child-work");
  const pending = Promise.withResolvers<void>();
  const events = hub.scope(owner, () => undefined);
  let released = false;
  child.defer(() => {
    released = true;
  });
  events.on(notice, () => pending.promise, child);
  owner.publish();
  const delivery = events.emit(notice);
  const closed = child[Symbol.asyncDispose]();
  expect(owner.busy).toBe(true);
  expect(released).toBe(false);
  pending.resolve();
  await delivery;
  await closed;
  expect(released).toBe(true);
  await owner.stop();
});

it("does not report foreground event failures a second time", async () => {
  const report = vi.fn<(error: unknown) => void>();
  const owner = lifetime(report);
  const hub = new EventHub();
  const failure = new Error("listener failed");
  hub.stage(
    "failure",
    () => {
      throw failure;
    },
    owner,
  );
  owner.publish();
  await expect(hub.emit("failure", undefined)).rejects.toMatchObject({ errors: [failure] });
  expect(report).not.toHaveBeenCalled();
  expect(owner.busy).toBe(false);
  await owner.stop();
});

it("owns child event listeners independently of the parent", async () => {
  const owner = lifetime();
  const child = owner.child("child");
  const notice = event<string>("child-notice");
  const hub = new EventHub();
  const events = hub.scope(owner, () => undefined);
  const rootListener = vi.fn<() => void>();
  const childListener = vi.fn<() => void>();
  events.on(notice, rootListener);
  events.on(notice, childListener, child);
  owner.publish();
  await events.emit(notice, "before");
  await child[Symbol.asyncDispose]();
  await events.emit(notice, "after");
  expect(rootListener.mock.calls).toEqual([["before"], ["after"]]);
  expect(childListener.mock.calls).toEqual([["before"]]);
  await owner.stop();
});
