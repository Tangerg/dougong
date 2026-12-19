import type { StandardSchemaV1 } from "@standard-schema/spec";
import { expect, it, vi } from "vitest";
import { installPlugin, stagePlugin } from "../../../shared/test-support/plugins";
import { createHost, definePlugin, type Plan } from "../src/index";
import { extensionPoint, optional, service } from "dougong/contracts";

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

it("keeps bindings across configuration and implementation changes while restarting consumers", async () => {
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

  const replace = host.change();
  replace.replace(host.installation("writer")!, {
    plugin: definePlugin({
      name: "replacement",
      provides: { renamed: value },
      setup: () => ({ renamed: 3 }),
    }),
  });
  await host.apply(await host.plan(replace));
  expect(host.diagnostics.get().bindings).toBe(before.bindings);
  expect(seen).toEqual([1, 2, 3]);
});

it("keeps the exact unaffected bindings across membership and layer changes", async () => {
  await using host = createHost();
  const other = service<number>("plan/optional");
  const initial = host.change();
  initial.install("writer", { plugin: provider(1) });
  stagePlugin(initial, { name: "reader", requires: { value }, setup() {} });
  const seen: Array<number | undefined> = [];
  stagePlugin(initial, {
    name: "optional",
    requires: { other: optional(other) },
    setup({ dependencies }) {
      seen.push(dependencies.other);
    },
  });
  await host.apply(await host.plan(initial));
  await host.start();
  const before = host.diagnostics.get().bindings;
  const unrelated = host.change();
  stagePlugin(unrelated, { name: "unrelated", setup() {} });
  const plan = await host.plan(unrelated);
  expect(plan.report.bindings.after).toBe(before);
  await host.apply(plan);
  expect(host.diagnostics.get().bindings).toBe(before);

  const provide = host.change();
  stagePlugin(provide, {
    name: "forwarder",
    requires: { value },
    provides: { other },
    setup: ({ dependencies }) => ({ other: dependencies.value + 1 }),
  });
  const replacement = await host.plan(provide);
  const { after } = replacement.report.bindings;
  expect(after.map((row) => row.installation)).toEqual(["reader", "forwarder", "optional"]);
  expect(after[0]).toBe(before[1]);
  expect(after[2]).not.toBe(before[0]);
  expect(after[2]?.provider).toBe("forwarder");
  expect(before[0]?.provider).toBeUndefined();
  await host.apply(replacement);
  expect(host.diagnostics.get().bindings).toBe(after);
  expect(seen).toEqual([undefined, 2]);

  const reorder = host.change();
  reorder.replace(host.installation("reader")!, {
    plugin: definePlugin({ name: "reader", requires: { other, value }, setup() {} }),
  });
  const reordered = await host.plan(reorder);
  const rows = reordered.report.bindings.after;
  expect(rows.map((row) => row.contract)).toEqual([value.id, other.id, value.id, other.id]);
  expect(rows[0]).toBe(after[1]);
  expect(rows[2]).toBe(after[0]);
  expect(rows[3]).toBe(after[2]);
  await host.apply(reordered);
  expect(host.diagnostics.get().bindings).toBe(rows);
});

it("uses the new alias without rebinding until a Service changes to an ExtensionPoint", async () => {
  await using host = createHost();
  const initial = host.change();
  initial.install("provider", { plugin: provider(7) });
  const seen: unknown[] = [];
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

  const reader = host.installation("reader")!;
  const rename = host.change();
  rename.replace(reader, {
    plugin: definePlugin({
      name: "reader",
      requires: { renamed: value },
      setup({ dependencies }) {
        seen.push(dependencies.renamed);
      },
    }),
  });
  const renamed = await host.plan(rename);
  expect(renamed.report.bindings.after).toBe(renamed.report.bindings.before);
  await host.apply(renamed);
  const switchKind = host.change();
  switchKind.replace(reader, {
    plugin: definePlugin({
      name: "reader",
      requires: { renamed: extensionPoint<number>(value.id) },
      setup({ dependencies }) {
        seen.push(dependencies.renamed.get());
      },
    }),
  });
  const plan = await host.plan(switchKind);
  expect(plan.report.bindings.after).toEqual([]);
  await host.apply(plan);
  expect(seen).toEqual([7, 7, []]);
});

it("keeps Service bindings while a failed change restores the former ExtensionPoint", async () => {
  await using host = createHost();
  const first = extensionPoint<number>("first");
  const second = extensionPoint<number>("second");
  await installPlugin(host, {
    name: "writer",
    provides: { value },
    setup({ contributions }) {
      contributions.add(first, "old", 1);
      contributions.add(second, "new", 2);
      return { value: 7 };
    },
  });
  await host.start();
  const seen: unknown[] = [];
  await installPlugin(host, {
    name: "reader",
    requires: { first, value },
    setup({ dependencies }) {
      seen.push([dependencies.first.get()[0]?.key, dependencies.value]);
    },
  });
  const change = host.change();
  change.replace(host.installation("reader")!, {
    plugin: definePlugin({
      name: "candidate",
      requires: { value, second },
      setup({ dependencies }) {
        seen.push([dependencies.second.get()[0]?.key, dependencies.value]);
        throw new Error("candidate failed");
      },
    }),
  });
  const plan = await host.plan(change);
  expect(plan.report.bindings.after).toBe(plan.report.bindings.before);
  await expect(host.apply(plan)).rejects.toMatchObject({ details: { outcome: "restored" } });
  expect(seen).toEqual([
    ["old", 7],
    ["new", 7],
    ["old", 7],
  ]);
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

it("waits for the deepest provider when a shallower dependency is visited last", async () => {
  await using host = createHost();
  await host.start();
  const forwarded = service<number>("plan/forwarded");
  const peer = service<number>("plan/peer");
  const seen: Array<number | undefined> = [];
  const change = host.change();
  stagePlugin(change, {
    name: "consumer",
    requires: { forwarded, peer: optional(peer) },
    setup({ dependencies }) {
      seen.push(dependencies.forwarded, dependencies.peer);
    },
  });
  change.install("source", { plugin: provider(7) });
  stagePlugin(change, { name: "peer", provides: { peer }, setup: () => ({ peer: 5 }) });
  stagePlugin(change, {
    name: "middle",
    requires: { value },
    provides: { forwarded },
    setup: ({ dependencies }) => ({ forwarded: dependencies.value }),
  });
  const plan = await host.plan(change);
  expect(plan.report.candidates.installations.map(({ id }) => id)).toEqual([
    "source",
    "peer",
    "middle",
    "consumer",
  ]);
  await host.apply(plan);
  expect(seen).toEqual([7, 5]);
});

it("skips untouched layers and orders affected peers by their own graph", async () => {
  const forwarded = service<number>("plan/forwarded");
  const starts: string[] = [];
  const reader = definePlugin({
    name: "reader",
    requires: { forwarded },
    setup({ metadata, dependencies }) {
      starts.push(`${metadata.installationId}=${dependencies.forwarded}`);
    },
  });
  const independent = definePlugin({
    name: "independent",
    setup() {
      starts.push("independent");
    },
  });
  await using host = createHost();
  const initial = host.change();
  const first = initial.install("first", { plugin: reader });
  initial.install("source", { plugin: provider(7) });
  stagePlugin(initial, {
    name: "middle",
    requires: { value },
    provides: { forwarded },
    setup: ({ dependencies }) => ({ forwarded: dependencies.value }),
  });
  const other = initial.install("other", { plugin: independent });
  const second = initial.install("second", { plugin: reader });
  await host.apply(await host.plan(initial));
  await host.start();
  starts.length = 0;

  const competing = host.change();
  competing.remove(first);
  const removal = await host.plan(competing);
  const update = host.change();
  update.replace(second, { plugin: reader });
  update.replace(other, { plugin: independent });
  update.replace(first, { plugin: reader });
  const plan = await host.plan(update);
  expect(plan.report.stopOrder).toEqual(["second", "first", "other"]);
  await host.apply(plan);
  expect(starts).toEqual(["independent", "first=7", "second=7"]);
  await expect(host.apply(removal)).rejects.toMatchObject({ code: "PLAN_STALE" });
});

it("keeps unaffected Instances bound when a provider moves during rollback and commit", async () => {
  const stable = service<number>("plan/stable");
  const seen: number[] = [];
  await using host = createHost();
  const initial = host.change();
  const original = initial.install("original", { plugin: provider(1) });
  stagePlugin(initial, {
    name: "stable",
    provides: { stable },
    setup: ({ metadata }) => ({ stable: metadata.generation }),
  });
  stagePlugin(initial, {
    name: "reader",
    requires: { value },
    setup({ dependencies }) {
      seen.push(dependencies.value);
      if (dependencies.value === 2) throw new Error("broken candidate");
    },
  });
  await host.apply(await host.plan(initial));
  await host.start();
  const readStable = () => host.useSync(stable, (item) => item);
  const retained = readStable();
  const switchProvider = async (next: number) => {
    const change = host.change();
    change.remove(original);
    change.install("replacement", { plugin: provider(next) });
    return host.apply(await host.plan(change));
  };

  await expect(switchProvider(2)).rejects.toMatchObject({ details: { outcome: "restored" } });
  expect(readStable()).toBe(retained);
  expect(host.installation("original")).toBe(original);
  expect(host.installation("replacement")).toBeUndefined();
  expect(host.useSync(value, (current) => current)).toBe(1);

  await switchProvider(3);
  expect(readStable()).toBe(retained);
  expect(original.status).toBe("removed");
  expect(host.diagnostics.get().installations.map((item) => item.id)).toEqual([
    "stable",
    "reader",
    "replacement",
  ]);
  expect(seen).toEqual([1, 2, 1, 3]);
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

it("explains each change kind through origins, bindings, impact and order without configuration values", async () => {
  await using host = createHost();
  await installPlugin(host, {
    name: "consumer",
    requires: { value: optional(value) },
    setup() {},
  });
  await host.start();
  const install = host.change();
  const installation = install.install("provider", {
    plugin: provider(1),
    configuration: { secret: "not-public" },
    origin: { revision: "one" },
  });
  const installing = await host.plan(install);
  expect(installing.report.operations).toEqual([
    {
      kind: "install",
      id: "provider",
      before: undefined,
      after: { plugin: providerContracts, origin: { revision: "one" } },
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
  expect(JSON.stringify(installing.report)).not.toContain("not-public");
  await host.apply(installing);

  const update = host.change();
  update.replace(installation, { plugin: provider(2), origin: { revision: "two" } });
  const updating = await host.plan(update);
  expect(updating.report.operations).toEqual([
    {
      kind: "replace",
      id: "provider",
      before: { plugin: providerContracts, origin: { revision: "one" } },
      after: { plugin: providerContracts, origin: { revision: "two" } },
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
  expect(updating.report.bindings.before).toBe(updating.report.bindings.after);
  expect(updating.report.stopOrder).toEqual(["consumer", "provider"]);
  expect(updating.report.candidates).toMatchObject({
    action: "prepare",
    installations: [
      { id: "provider", origin: { revision: "two" } },
      { id: "consumer", origin: undefined },
    ],
  });
  await host.apply(updating);

  const remove = host.change();
  remove.remove(installation);
  const removing = await host.plan(remove);
  expect(removing.report.operations).toEqual([
    {
      kind: "remove",
      id: "provider",
      before: { plugin: providerContracts, origin: { revision: "two" } },
      after: undefined,
    },
  ]);
  expect(removing.report.bindings.before).toEqual([
    { installation: "consumer", contract: value.id, optional: true, provider: "provider" },
  ]);
  expect(removing.report.bindings.after).toEqual([
    { installation: "consumer", contract: value.id, optional: true, provider: undefined },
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
  abandoned.revisionSignal.onAbort(() => {
    observed.push(pending.status);
    revisions.push(host.diagnostics.get().stateRevision);
    replanned.resolve(host.plan(host.change()));
  });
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
