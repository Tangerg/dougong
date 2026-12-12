import type { StandardSchemaV1 } from "@standard-schema/spec";
import { expect, it, vi } from "vitest";
import { installPlugin, stagePlugin } from "../../../shared/test-support/plugins";
import {
  createHost,
  definePlugin,
  extensionPoint,
  optional,
  type Plan,
  service,
} from "../src/index";

const value = service<number>("plan/value");
const providerContracts = {
  name: "provider",
  requires: [],
  provides: [{ alias: "value", id: value.id }],
};
const provider = (number: number) =>
  definePlugin({
    name: "provider",
    provides: { value },
    setup: (_context, _configuration: { readonly secret: string } | undefined) => ({
      value: number,
    }),
  });

it("reports the exact declarations and provider identities for each change kind", async () => {
  await using host = createHost();
  await installPlugin(host, {
    name: "consumer",
    requires: { value: optional(value) },
    setup() {},
  });
  await host.start();
  const install = host.change();
  const installation = install.install("provider", { plugin: provider(1) });
  const installing = await host.plan(install);
  expect(installing.report.operations).toEqual([
    {
      kind: "install",
      id: "provider",
      before: undefined,
      after: { plugin: providerContracts, origin: undefined },
    },
  ]);
  expect(installing.report.impact).toEqual([
    { installation: "provider", kind: "installed" },
    {
      installation: "consumer",
      kind: "providerChanged",
      services: [{ contract: value.id, provider: "provider" }],
    },
  ]);
  await host.apply(installing);

  const update = host.change();
  update.replace(installation, { plugin: provider(2), origin: { revision: "next" } });
  const updating = await host.plan(update);
  expect(updating.report.operations).toEqual([
    {
      kind: "replace",
      id: "provider",
      before: { plugin: providerContracts, origin: undefined },
      after: { plugin: providerContracts, origin: { revision: "next" } },
    },
  ]);
  expect(updating.report.impact).toEqual([
    { installation: "provider", kind: "updated" },
    {
      installation: "consumer",
      kind: "providerChanged",
      services: [{ contract: value.id, previousProvider: "provider", provider: "provider" }],
    },
  ]);
  await host.apply(updating);

  const remove = host.change();
  remove.remove(installation);
  const removing = await host.plan(remove);
  expect(removing.report.operations).toEqual([
    {
      kind: "remove",
      id: "provider",
      before: { plugin: providerContracts, origin: { revision: "next" } },
      after: undefined,
    },
  ]);
  expect(removing.report.impact).toEqual([
    { installation: "provider", kind: "removed" },
    {
      installation: "consumer",
      kind: "providerChanged",
      services: [{ contract: value.id, previousProvider: "provider" }],
    },
  ]);
  await host.apply(removing);
});

it("keeps bindings across configuration revisions while restarting the bound consumer", async () => {
  await using host = createHost();
  const initial = host.change();
  const seen: number[] = [];
  const writer = initial.install("writer", {
    plugin: definePlugin({
      name: "writer",
      provides: { value },
      setup: (_context, configuration: number) => ({ value: configuration }),
    }),
    configuration: 1,
  });
  initial.install("reader", {
    plugin: definePlugin({
      name: "reader",
      requires: { value },
      setup({ dependencies }) {
        seen.push(dependencies.value);
      },
    }),
  });
  await host.apply(await host.plan(initial));
  await host.start();
  const before = host.diagnostics.get();
  const change = host.change();
  change.configure(writer, 2);
  const plan = await host.plan(change);
  expect(plan.report.bindings.after).toBe(before.bindings);
  expect(plan.report.stopOrder).toEqual(["reader", "writer"]);
  expect(plan.report.impact.map((item) => item.kind)).toEqual(["updated", "providerChanged"]);
  await host.apply(plan);
  expect(host.diagnostics.get().bindings).toBe(before.bindings);
  expect(seen).toEqual([1, 2]);
});

it("validates only edited declarations in change order without reordering peers", async () => {
  await using host = createHost();
  const validate = vi.fn<(input: unknown) => { value: number }>((input) => ({
    value: Number(input),
  }));
  const plugin = definePlugin({
    name: "configured",
    configuration: { "~standard": { version: 1, vendor: "test", validate } },
    setup() {},
  });
  const initial = host.change();
  const first = initial.install("first", { plugin, configuration: 0 });
  const second = initial.install("second", { plugin, configuration: 0 });
  initial.install("untouched", { plugin, configuration: 0 });
  await host.apply(await host.plan(initial));
  validate.mockClear();
  const change = host.change();
  change.configure(second, 2);
  change.configure(first, 1);
  await host.apply(await host.plan(change));
  expect(validate.mock.calls).toEqual([[2], [1]]);
  expect(host.diagnostics.get().installations.map(({ id }) => id)).toEqual([
    "first",
    "second",
    "untouched",
  ]);
});

it("reports both changed Services on the one Installation that restarts", async () => {
  const other = service<number>("plan/other");
  const observed: Array<[number | undefined, number | undefined]> = [];
  await using host = createHost();
  await installPlugin(host, {
    name: "reader",
    requires: { value: optional(value), other: optional(other) },
    setup({ dependencies }) {
      observed.push([dependencies.value, dependencies.other]);
    },
  });
  await host.start();
  const change = host.change();
  stagePlugin(change, {
    name: "writer",
    provides: { value, other },
    setup: () => ({ value: 1, other: 2 }),
  });
  const plan = await host.plan(change);
  expect(plan.report.impact).toEqual([
    { installation: "writer", kind: "installed" },
    {
      installation: "reader",
      kind: "providerChanged",
      services: [
        { contract: value.id, provider: "writer" },
        { contract: other.id, provider: "writer" },
      ],
    },
  ]);
  expect((await host.apply(plan)).affectedInstallations).toEqual(["writer", "reader"]);
  expect(observed).toEqual([
    [undefined, undefined],
    [1, 2],
  ]);
});

it("explains declaration origins, both binding states and publication order without configuration values", async () => {
  const consumer = definePlugin({
    name: "consumer",
    requires: { value: optional(value) },
    setup() {},
  });
  await using host = createHost();
  const initial = host.change();
  initial.install("provider", {
    plugin: provider(1),
    configuration: { secret: "not-public" },
    origin: { revision: "one" },
  });
  initial.install("consumer", { plugin: consumer });
  await host.apply(await host.plan(initial));
  await host.start();
  const update = host.change();
  update.replace(host.installation("provider")!, {
    plugin: provider(2),
    origin: { revision: "two" },
  });
  const plan = await host.plan(update);
  expect(plan.report.operations).toEqual([
    {
      kind: "replace",
      id: "provider",
      before: { plugin: providerContracts, origin: { revision: "one" } },
      after: { plugin: providerContracts, origin: { revision: "two" } },
    },
  ]);
  expect(plan.report.bindings.before).toEqual(plan.report.bindings.after);
  expect(plan.report.stopOrder).toEqual(["consumer", "provider"]);
  expect(plan.report.candidates.action).toBe("prepare");
  expect(plan.report.candidates.installations).toEqual([
    { id: "provider", origin: { revision: "two" } },
    { id: "consumer", origin: undefined },
  ]);
  expect(JSON.stringify(plan.report)).not.toContain("not-public");
  await host.apply(plan);

  const remove = host.change();
  remove.remove(host.installation("provider")!);
  const removal = await host.plan(remove);
  expect(removal.report.bindings.before).toEqual([
    { installation: "consumer", contract: value.id, optional: true, provider: "provider" },
  ]);
  expect(removal.report.bindings.after).toEqual([
    { installation: "consumer", contract: value.id, optional: true, provider: undefined },
  ]);
  expect(removal.report.impact).toContainEqual({
    installation: "consumer",
    kind: "providerChanged",
    services: [{ contract: value.id, previousProvider: "provider" }],
  });
  expect(removal.report.operations[0]).toMatchObject({
    before: { origin: { revision: "two" } },
    after: undefined,
  });
  await host.apply(removal);
});

it("uses the same bindings to explain, inject and retire a consumer with several aliases", async () => {
  const label = service<string>("plan/label");
  const missing = service<boolean>("plan/missing");
  const actions = extensionPoint<string>("plan/actions");
  const observation = vi.fn<(...values: ReadonlyArray<unknown>) => void>();
  const released: string[] = [];
  const host = createHost();
  const initial = host.change();
  stagePlugin(initial, {
    name: "consumer",
    requires: {
      actions,
      first: value,
      label: optional(label),
      missing: optional(missing),
    },
    setup({ dependencies, lifetime }) {
      observation(
        dependencies.actions.get(),
        dependencies.first,
        dependencies.label,
        dependencies.missing,
      );
      lifetime.defer(() => released.push("consumer"));
    },
  });
  stagePlugin(initial, {
    name: "provider",
    provides: { value, label },
    setup({ lifetime }) {
      lifetime.defer(() => released.push("provider"));
      return { value: 7, label: "shared provider" };
    },
  });
  await host.apply(await host.plan(initial));
  try {
    await host.start();

    expect(observation).toHaveBeenCalledExactlyOnceWith([], 7, "shared provider", undefined);
    expect(
      host.diagnostics.get().bindings.filter((binding) => binding.installation === "consumer"),
    ).toEqual([
      { installation: "consumer", contract: value.id, optional: false, provider: "provider" },
      { installation: "consumer", contract: label.id, optional: true, provider: "provider" },
      { installation: "consumer", contract: missing.id, optional: true, provider: undefined },
    ]);
  } finally {
    await host.stop();
  }

  expect(released).toEqual(["consumer", "provider"]);
});

it("reports declaration-only changes without claiming runtime stop or publish work", async () => {
  const host = createHost();
  const change = host.change();
  const group = change.group("root");
  change.install("provider", { plugin: provider(1) }, group);
  const plan = await host.plan(change);
  expect(plan.report.operations).toEqual([
    { kind: "group", id: "root", parentId: undefined },
    {
      kind: "install",
      id: "provider",
      before: undefined,
      after: { plugin: providerContracts, origin: undefined },
    },
  ]);
  expect(plan.report.stopOrder).toEqual([]);
  expect(plan.report.candidates).toEqual({
    action: "declare",
    installations: [{ id: "provider", origin: undefined }],
  });
  expect(Object.isFrozen(plan.report.bindings)).toBe(true);
  await host.apply(plan);
});

it("captures normalized configuration once and consumes only the issuing Host plan", async () => {
  const validate = vi.fn<(input: unknown) => { value: { n: number } }>((input) => ({
    value: { n: Number(input) },
  }));
  const schema: StandardSchemaV1<string, { n: number }> = {
    "~standard": { version: 1 as const, vendor: "test", validate },
  };
  const plugin = definePlugin({
    name: "configured",
    configuration: schema,
    provides: { value },
    setup(_context, configuration) {
      return { value: configuration.n };
    },
  });
  const host = createHost(),
    other = createHost();
  const change = host.change();
  change.install("configured", { plugin, configuration: "3" });
  const plan = await host.plan(change);
  expect(validate).toHaveBeenCalledOnce();
  expect(host.installation("configured")).toBeUndefined();
  expect(Object.isFrozen(plan)).toBe(true);
  expect(Object.isFrozen(plan.report)).toBe(true);
  await expect(other.apply(plan)).rejects.toMatchObject({ code: "PLAN_FOREIGN" });
  await expect(host.apply({ report: plan.report } as Plan)).rejects.toMatchObject({
    code: "PLAN_FOREIGN",
  });
  await host.apply(plan);
  await host.start();
  expect(validate).toHaveBeenCalledOnce();
  expect(await host.use(value, (result) => result)).toBe(3);
  await expect(host.apply(plan)).rejects.toMatchObject({ code: "PLAN_CONSUMED" });
  await host.stop();
});

it("rejects stale plans before touching resources", async () => {
  const dispose = vi.fn<() => void>();
  await using host = createHost();
  await installPlugin(host, {
    name: "a",
    provides: { value },
    setup({ lifetime }) {
      lifetime.defer(dispose);
      return { value: 1 };
    },
  });
  await host.start();
  const first = host.change(),
    second = host.change();
  first.replace(host.installation("a")!, { plugin: provider(2) });
  second.replace(host.installation("a")!, { plugin: provider(3) });
  const [firstPlan, secondPlan] = await Promise.all([host.plan(first), host.plan(second)]);
  await host.apply(firstPlan);
  await expect(host.apply(secondPlan)).rejects.toMatchObject({
    code: "PLAN_STALE",
    details: {
      expectedRevision: firstPlan.report.baseStateRevision,
      stateRevision: host.stateRevision,
    },
  });
  expect(dispose).toHaveBeenCalledOnce();
  expect(await host.use(value, (result) => result)).toBe(2);
});

it("publishes the new revision and retires pending handles before notifying Plan holders", async () => {
  await using host = createHost();
  const draft = host.change();
  const pending = draft.install("abandoned", { plugin: provider(1) });
  const abandoned = await host.plan(draft);
  const empty = await host.plan(host.change());
  await host.apply(empty);
  expect(empty.revisionSignal.aborted).toBe(false);

  const revisions: number[] = [];
  using _subscription = host.diagnostics.subscribe(() => {
    host.diagnostics.get();
  });
  const observed: string[] = [];
  const replanned = Promise.withResolvers<Plan>();
  abandoned.revisionSignal.addEventListener(
    "abort",
    () => {
      observed.push(pending.status);
      revisions.push(host.diagnostics.get().stateRevision);
      replanned.resolve(host.plan(host.change()));
    },
    { once: true },
  );
  await host.start();
  expect(observed).toEqual(["removed"]);
  expect(revisions).toEqual([host.stateRevision]);
  expect(abandoned.revisionSignal.reason).toMatchObject({
    code: "PLAN_STALE",
    details: {
      expectedRevision: abandoned.report.baseStateRevision,
      stateRevision: host.stateRevision,
    },
  });
  const current = await replanned.promise;
  expect(current.revisionSignal.aborted).toBe(false);
  expect(current.report.baseStateRevision).toBe(host.stateRevision);
  await host.apply(current);
});

it("does not execute setup while planning and retains empty change identity", async () => {
  const setup = vi.fn<() => void>();
  await using host = createHost();
  const change = host.change();
  stagePlugin(change, { name: "a", setup });
  const plan = await host.plan(change);
  expect(setup).not.toHaveBeenCalled();
  await host.apply(plan);
  expect(setup).not.toHaveBeenCalled();
  const revision = host.stateRevision;
  const empty = await host.plan(host.change());
  expect(await host.apply(empty)).toEqual({ stateRevision: revision, affectedInstallations: [] });
  await expect(host.apply(empty)).rejects.toMatchObject({ code: "PLAN_CONSUMED" });
  expect(host.stateRevision).toBe(revision);
  await host.start();
  expect(setup).toHaveBeenCalledOnce();
});

it("restores using captured configuration without rerunning its validator", async () => {
  const validate = vi.fn<() => { value: undefined }>(() => ({ value: undefined }));
  const started: string[] = [];
  const old = definePlugin({
    name: "old",
    configuration: { "~standard": { version: 1 as const, vendor: "test", validate } },
    setup() {
      started.push("old");
    },
  });
  await using host = createHost();
  const initial = host.change();
  initial.install("a", { plugin: old });
  await host.apply(await host.plan(initial));
  await host.start();
  const change = host.change();
  change.replace(host.installation("a")!, {
    plugin: definePlugin({
      name: "new",
      setup() {
        throw new Error("failure");
      },
    }),
  });
  await expect(host.apply(await host.plan(change))).rejects.toMatchObject({
    details: { outcome: "restored" },
  });
  expect(started).toEqual(["old", "old"]);
  expect(validate).toHaveBeenCalledOnce();
});

it("makes a ChangeSet one-shot and rejects foreign authorities", async () => {
  const host = createHost(),
    other = createHost();
  const change = host.change(),
    foreign = other.change();
  expect(Object.isFrozen(change)).toBe(true);
  const installation = change.install("a", { plugin: provider(1) });
  expect(() => change.remove(installation)).toThrow("only once");
  const group = change.group("later");
  expect(() => change.removeGroup(group)).toThrow("only once");
  await expect(host.plan({ ...change } as never)).rejects.toMatchObject({ code: "CHANGE_FOREIGN" });
  expect(() => change.remove({ ...installation } as never)).toThrowError(
    expect.objectContaining({ code: "INSTALLATION_FOREIGN" }),
  );
  expect(() => change.removeGroup({ ...group } as never)).toThrowError(
    expect.objectContaining({ code: "GROUP_FOREIGN" }),
  );
  await expect(other.plan(change)).rejects.toMatchObject({ code: "CHANGE_FOREIGN" });
  const plan = await host.plan(change);
  expect(plan.report.operations.map(({ kind }) => kind)).toEqual(["install", "group"]);
  await host.apply(plan);
  expect(host.installation("a")).toBe(installation);
  expect(host.group("later")).toBe(group);
  expect(() => change.install("b", { plugin: provider(2) })).toThrowError(
    expect.objectContaining({ code: "CHANGE_CONSUMED" }),
  );
  await expect(host.plan(change)).rejects.toMatchObject({ code: "CHANGE_CONSUMED" });
  expect(() => foreign.remove(installation)).toThrowError(
    expect.objectContaining({ code: "INSTALLATION_FOREIGN" }),
  );
});

it("rejects changes to Installations that are not committed", async () => {
  const host = createHost();
  const staged = host.change();
  const pending = staged.install("pending", { plugin: provider(1) });
  const premature = host.change();
  premature.remove(pending);
  await expect(host.plan(premature)).rejects.toMatchObject({ code: "INSTALLATION_UNCOMMITTED" });
  await host.apply(await host.plan(staged));
  const removal = host.change();
  removal.remove(pending);
  await host.apply(await host.plan(removal));
  const repeated = host.change();
  repeated.configure(pending, undefined);
  await expect(host.plan(repeated)).rejects.toMatchObject({ code: "INSTALLATION_UNCOMMITTED" });
});

it("reports validation failure without changing the running generation", async () => {
  const stop = vi.fn<() => void>();
  await using host = createHost();
  await installPlugin(host, {
    name: "a",
    provides: { value },
    setup({ lifetime }) {
      lifetime.defer(stop);
      return { value: 1 };
    },
  });
  await host.start();
  const before = host.diagnostics.get();
  const change = host.change();
  change.install("conflict", { plugin: provider(2) });
  await expect(host.plan(change)).rejects.toMatchObject({ code: "SERVICE_CONFLICT" });
  expect(host.diagnostics.get()).toBe(before);
  expect(stop).not.toHaveBeenCalled();
});

it("orders independent Installations by committed declarations even when drafts are staged out of order", async () => {
  await using host = createHost();
  const starts: string[] = [];
  const plugin = definePlugin({
    name: "ordered",
    setup({ metadata }) {
      starts.push(metadata.installationId);
    },
  });
  const earlierDraft = host.change();
  earlierDraft.install("committed-second", { plugin });
  const laterDraft = host.change();
  laterDraft.install("committed-first", { plugin });
  await host.apply(await host.plan(laterDraft));
  await host.apply(await host.plan(earlierDraft));

  const committed = host.diagnostics.get().installations.map(({ id }) => id);
  expect(committed).toEqual(["committed-first", "committed-second"]);
  await host.start();
  expect(starts).toEqual(committed);

  const change = host.change();
  for (const id of [...committed].reverse()) change.replace(host.installation(id)!, { plugin });
  const plan = await host.plan(change);
  expect(plan.report.candidates.installations.map(({ id }) => id)).toEqual(committed);
  await host.apply(plan);
  expect(starts).toEqual([...committed, ...committed]);
});

it.each(["install", "replace", "configure"])(
  "refuses %s staging when input normalization has already consumed the draft",
  async (operation) => {
    const original = definePlugin({ name: "staging.declaration", setup() {} });
    await using host = createHost();
    const initial = host.change();
    initial.install("owner", { plugin: original });
    await host.apply(await host.plan(initial));
    const installation = host.installation("owner")!;
    await host.start();
    const change = host.change();
    let planning: Promise<Plan> | undefined;
    const consumeDraft = () => {
      planning ??= host.plan(change);
    };
    expect(() => {
      if (operation === "install") {
        change.install("late", {
          get plugin() {
            consumeDraft();
            return original;
          },
        });
      } else if (operation === "configure") {
        change.configure(installation, {
          get value() {
            consumeDraft();
            return "late";
          },
        });
      } else {
        change.replace(installation, {
          get plugin() {
            consumeDraft();
            return original;
          },
        });
      }
    }).toThrow("planned");
    const plan = await planning!;
    expect(plan.report.operations).toEqual([]);
    await host.apply(plan);
    expect(host.diagnostics.get().installations).toHaveLength(1);
    expect(installation.status).toBe("running");
    await expect(host.plan(change)).rejects.toMatchObject({ code: "CHANGE_CONSUMED" });
  },
);
