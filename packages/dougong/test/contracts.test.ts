import { expect, it, vi } from "vitest";
import { installPlugin } from "../../../shared/test-support/plugins";
import { createHost, definePlugin, type PluginContext } from "../src/index";
import { event, extensionPoint, optional, service } from "dougong/contracts";

it("rejects empty and padded contract identities at declaration", () => {
  expect(() => service(" ")).toThrow(TypeError);
  expect(() => service(" app/theme ")).toThrow(TypeError);
});

it("keeps the shared service identity when a consumer makes its requirement optional", () => {
  const token = service<string>("app/theme");
  const requirement = optional(token);

  expect(Reflect.set(token, "id", "app/other")).toBe(false);
  expect(requirement.service).toEqual(token);
  expect(token.kind).toBe("service");
  expect(() => optional(event("app/changed") as never)).toThrow(TypeError);
});

it("captures a service declaration without retaining or reading application-only fields", () => {
  const token = service<number>("app/reader");
  const input = {
    ...token,
    label: "Reader",
    get service(): never {
      throw new Error("Only optional requirements have a service");
    },
  };
  const plugin = definePlugin({ name: "reader", requires: { input }, setup() {} });
  expect(plugin.requires?.input).toEqual({ id: token.id, kind: token.kind });
});

it("owns frozen Contract identities after normalizing structural declarations", async () => {
  const mutable = { id: "boundary.value", kind: "service" as const };
  const optionalToken = {
    kind: "optional" as const,
    service: { id: "boundary.optional", kind: "service" as const },
  };
  const provider = definePlugin({
    name: "boundary.provider",
    provides: { value: mutable as ReturnType<typeof service<number>> },
    setup: () => ({ value: 7 }),
  });
  let received: unknown;
  const consumer = definePlugin({
    name: "boundary.consumer",
    requires: {
      value: mutable as ReturnType<typeof service<number>>,
      maybe: optionalToken as ReturnType<typeof optional<number>>,
    },
    setup(context) {
      received = [context.dependencies.value, context.dependencies.maybe];
    },
  });
  mutable.id = "mutated";
  optionalToken.service.id = "also-mutated";
  await using host = createHost();
  const initial = host.change();
  initial.install("provider", { plugin: provider });
  initial.install("consumer", { plugin: consumer });
  await host.apply(await host.plan(initial));
  await host.start();
  expect(await host.use(service<number>("boundary.value"), (value) => value)).toBe(7);
  expect(received).toEqual([7, undefined]);
  expect(consumer.requires?.maybe.service.id).toBe("boundary.optional");
  expect(Object.isFrozen(consumer.requires?.maybe.service)).toBe(true);
  expect(Object.isFrozen(mutable)).toBe(false);
});

it("captures ContributionStore identity independently of a mutable input token", async () => {
  const original = extensionPoint<number>("owned/items");
  const mutable = { ...original };
  let retainedContext!: PluginContext<{}>;
  await using host = createHost();
  await installPlugin(
    host,
    {
      name: "owned.contributor",
      setup(context) {
        retainedContext = context;
      },
    },
    "owner",
  );
  await host.start();
  const first = retainedContext.contributions.add(mutable, "first", 1);
  mutable.id = "owned/changed";
  first[Symbol.dispose]();
  const second = retainedContext.contributions.add(original, "second", 2);
  expect(
    await host
      .contributions(original)
      .use({ installation: "owner", key: "second" }, (value) => [value]),
  ).toEqual([2]);
  second[Symbol.dispose]();
});

it("keeps each Contract kind in its own namespace", async () => {
  const id = "shared/name";
  const value = service<{ announce(): Promise<void> }>(id);
  const notice = event<number>(id);
  const items = extensionPoint<number>(id);
  const heard = vi.fn<(payload: number) => void>();
  await using host = createHost();
  await installPlugin(host, {
    name: "owner",
    requires: { items },
    provides: { value },
    setup({ dependencies, events, contributions }) {
      events.on(notice, heard);
      contributions.add(items, "entry", 2);
      return { value: { announce: () => events.emit(notice, dependencies.items.get().length) } };
    },
  });
  await host.start();
  await host.use(value, (provided) => provided.announce());
  expect(heard).toHaveBeenCalledExactlyOnceWith(1);
  expect(
    await host.contributions(items).use({ installation: "owner", key: "entry" }, (entry) => entry),
  ).toBe(2);
});
