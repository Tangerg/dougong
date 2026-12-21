import { expect, it, vi } from 'vitest';
import { stagePlugin } from '../../../shared/test-support/plugins';
import { createCancellation, createHost, definePlugin } from '../src/index';
import { service } from 'dougong/contracts';

it('groups installation ownership without creating another capability namespace', async () => {
  const serviceA = service<number>('group/a'),
    serviceB = service<number>('group/b');
  await using host = createHost();
  const change = host.change();
  const parent = change.group('parent'),
    child = change.group('child', parent),
    other = change.group('other');
  change.install(
    'provider',
    {
      plugin: definePlugin({
        name: 'provider',
        provides: { serviceA },
        setup: () => ({ serviceA: 1 }),
      }),
    },
    parent,
  );
  change.install(
    'consumer',
    {
      plugin: definePlugin({
        name: 'consumer',
        requires: { serviceA },
        provides: { serviceB },
        setup: ({ dependencies }) => ({ serviceB: dependencies.serviceA + 1 }),
      }),
    },
    other,
  );
  change.install('nested', { plugin: definePlugin({ name: 'nested', setup() {} }) }, child);
  await host.apply(await host.plan(change));
  await host.start();
  expect(await host.use(serviceB, (result) => result)).toBe(2);
  const snapshot = host.diagnostics.get();
  expect(snapshot.groups).toEqual([
    { id: 'parent', parentId: undefined },
    { id: 'child', parentId: 'parent' },
    { id: 'other', parentId: undefined },
  ]);
  expect(snapshot.groups[0]).not.toBe(parent);
  expect(() => Reflect.apply(host.change().removeGroup, undefined, [snapshot.groups[0]])).toThrow(
    expect.objectContaining({ code: 'GROUP_FOREIGN' }),
  );
  const invalid = host.change();
  invalid.removeGroup(parent);
  await expect(host.plan(invalid)).rejects.toMatchObject({ code: 'SERVICE_MISSING' });
  expect(host.group('parent')).toBe(parent);
  const remove = host.change();
  remove.removeGroup(parent);
  remove.removeGroup(other);
  await host.apply(await host.plan(remove));
  expect(host.diagnostics.get().groups).toEqual([]);
  expect(host.diagnostics.get().installations).toEqual([]);
  expect(host.group('child')).toBeUndefined();
  expect(
    snapshot.installations.filter((item) => item.groupId === 'child').map((item) => item.id),
  ).toEqual(['nested']);
});

it('removes descendants in one plan and preserves unrelated Instances', async () => {
  const stopped = vi.fn<() => void>(),
    otherStarted = vi.fn<() => void>();
  await using host = createHost();
  const initial = host.change();
  const groupRoot = initial.group('root');
  const groupChild = initial.group('child', groupRoot);
  initial.install(
    'child',
    {
      plugin: definePlugin({
        name: 'child',
        setup({ lifetime }) {
          lifetime.defer(stopped);
        },
      }),
    },
    groupChild,
  );
  stagePlugin(initial, { name: 'other', setup: otherStarted });
  await host.apply(await host.plan(initial));
  await host.start();
  const change = host.change();
  change.removeGroup(host.group('root')!);
  const plan = await host.plan(change);
  expect(plan.report.impact.map(({ installation }) => installation)).toEqual(['child']);
  await host.apply(plan);
  expect(stopped).toHaveBeenCalledOnce();
  expect(otherStarted).toHaveBeenCalledOnce();
  expect(host.diagnostics.get().groups).toEqual([]);
});

it('plans overlapping Group removals once for each affected Installation', async () => {
  const plugin = definePlugin({ name: 'group.member', setup() {} });
  const host = createHost();
  const initial = host.change();
  const outer = initial.group('outer');
  const inner = initial.group('inner', outer);
  for (const group of [outer, inner, initial.group('sibling'), initial.group('keep')])
    initial.install(group.id, { plugin }, group);
  await host.apply(await host.plan(initial));
  const change = host.change();
  for (const id of ['sibling', 'inner', 'outer']) change.removeGroup(host.group(id)!);
  const plan = await host.plan(change);
  expect(plan.report.impact.map(({ installation }) => installation)).toEqual([
    'outer',
    'inner',
    'sibling',
  ]);
  await host.apply(plan);
  expect(host.diagnostics.get().groups.map((group) => group.id)).toEqual(['keep']);
  expect(host.diagnostics.get().installations.map((installation) => installation.id)).toEqual([
    'keep',
  ]);
});

it('rejects duplicate and foreign Group identities', async () => {
  const host = createHost();
  const initial = host.change();
  initial.group('x');
  await host.apply(await host.plan(initial));
  const duplicate = host.change();
  duplicate.group('x');
  await expect(host.plan(duplicate)).rejects.toMatchObject({ code: 'GROUP_CONFLICT' });
  const other = createHost();
  const otherChange = other.change();
  otherChange.group('foreign');
  await other.apply(await other.plan(otherChange));
  expect(() => host.change().group('child', other.group('foreign'))).toThrowError(
    expect.objectContaining({ code: 'GROUP_FOREIGN' }),
  );
});

it('commits a Group-only Plan even when no Installation is affected', async () => {
  const host = createHost();
  const revision = host.stateRevision;
  const change = host.change();
  const group = change.group('group');
  const plan = await host.plan(change);
  expect(plan.report.impact.map(({ installation }) => installation)).toEqual([]);
  expect(await host.apply(plan)).toEqual({
    stateRevision: revision + 1,
    affectedInstallations: [],
  });
  expect(host.group('group')).toBe(group);
});

it('shares committed bindings through an empty Plan and a Group-only commit', async () => {
  const value = service<number>('group/shared-binding');
  const provider = definePlugin({
    name: 'provider',
    provides: { value },
    setup: () => ({ value: 1 }),
  });
  const consumer = definePlugin({ name: 'consumer', requires: { value }, setup() {} });
  await using host = createHost();
  const initial = host.change();
  initial.install('provider', { plugin: provider });
  initial.install('consumer', { plugin: consumer });
  await host.apply(await host.plan(initial));
  await host.start();
  const before = host.diagnostics.get();
  const empty = await host.plan(host.change());
  expect(empty.report.bindings.before).toBe(before.bindings);
  expect(empty.report.bindings.after).toBe(before.bindings);
  await host.apply(empty);
  expect(host.diagnostics.get()).toBe(before);

  const change = host.change();
  const group = change.group('independent');
  const plan = await host.plan(change);
  expect(plan.report.bindings.after).toBe(before.bindings);
  expect(plan.report.candidates).toEqual({ action: 'prepare', installations: [] });
  await host.apply(plan);
  expect(host.group('independent')).toBe(group);
  expect(host.stateRevision).toBe(before.stateRevision + 1);
  expect(host.diagnostics.get().bindings).toBe(before.bindings);
  expect(host.diagnostics.get().installations).toEqual(before.installations);
  expect(await host.use(value, (current) => current)).toBe(1);
});

it('preserves other Plans when a Group-only change is cancelled before commit', async () => {
  await using host = createHost();
  await host.start();
  const revision = host.stateRevision;
  const accepted = host.change();
  const group = accepted.group('accepted');
  const acceptedPlan = await host.plan(accepted);
  const cancelled = host.change();
  cancelled.group('cancelled');
  const cancelledPlan = await host.plan(cancelled);
  const controller = createCancellation();
  const reason = new Error('Group change withdrawn');
  {
    using _subscription = host.diagnostics.subscribe(() => {
      if (host.status === 'changing') controller.abort(reason);
    });
    await expect(host.apply(cancelledPlan, controller.signal)).rejects.toBe(reason);
  }
  expect(host.stateRevision).toBe(revision);
  expect(host.group('cancelled')).toBeUndefined();
  await host.apply(acceptedPlan);
  expect(host.group('accepted')).toBe(group);
});

it('rejects late plans targeting a removed Group even after its id is reused', async () => {
  const host = createHost();
  const initial = host.change();
  initial.group('x');
  await host.apply(await host.plan(initial));
  const group = host.group('x')!;
  const pending = host.change();
  const candidate = pending.install(
    'a',
    { plugin: definePlugin({ name: 'a', setup() {} }) },
    group,
  );
  const remove = host.change();
  remove.removeGroup(group);
  await host.apply(await host.plan(remove));
  const replacing = host.change();
  const replacement = replacing.group('x');
  await host.apply(await host.plan(replacing));
  await expect(host.plan(pending)).rejects.toMatchObject({ code: 'GROUP_UNCOMMITTED' });
  expect(candidate.status).toBe('removed');
  expect(host.installation('a')).toBeUndefined();
  const repeated = host.change();
  repeated.removeGroup(group);
  await expect(host.plan(repeated)).rejects.toMatchObject({ code: 'GROUP_UNCOMMITTED' });
  expect(host.group('x')).toBe(replacement);
});

it("rejects a staged child when another Group takes its parent's id", async () => {
  const host = createHost();
  const initial = host.change();
  const parent = initial.group('parent');
  await host.apply(await host.plan(initial));
  const pending = host.change();
  pending.group('child', parent);
  const remove = host.change();
  remove.removeGroup(parent);
  await host.apply(await host.plan(remove));
  const replace = host.change();
  const replacement = replace.group('parent');
  await host.apply(await host.plan(replace));
  await expect(host.plan(pending)).rejects.toMatchObject({ code: 'GROUP_UNCOMMITTED' });
  expect(host.group('child')).toBeUndefined();
  const added = host.change();
  const child = added.group('child', replacement);
  await host.apply(await host.plan(added));
  expect(host.group('child')).toBe(child);
  expect(child.parentId).toBe(replacement.id);
});

it('rejects conflicting edits inside a removed subtree', async () => {
  const host = createHost();
  const initial = host.change();
  const groupX = initial.group('x');
  initial.install('a', { plugin: definePlugin({ name: 'a', setup() {} }) }, groupX);
  await host.apply(await host.plan(initial));
  const change = host.change();
  change.removeGroup(host.group('x')!);
  change.configure(host.installation('a')!, undefined);
  await expect(host.plan(change)).rejects.toMatchObject({ code: 'CHANGE_CONFLICT' });
  expect(host.installation('a')).toBeDefined();
});

it('rejects an installation staged in a removed subtree in either command order', async () => {
  await using host = createHost();
  const initial = host.change();
  const parent = initial.group('parent');
  const child = initial.group('child', parent);
  await host.apply(await host.plan(initial));
  const plugin = definePlugin({ name: 'member', setup() {} });
  for (const removalFirst of [true, false]) {
    const change = host.change();
    if (removalFirst) change.removeGroup(parent);
    change.install('new', { plugin }, child);
    if (!removalFirst) change.removeGroup(parent);
    await expect(host.plan(change)).rejects.toMatchObject({ code: 'CHANGE_CONFLICT' });
    expect(host.group('child')).toBe(child);
    expect(host.installation('new')).toBeUndefined();
    expect(host.stateRevision).toBe(1);
  }
});

it('removes a deeply nested Group without depending on the JavaScript call stack', async () => {
  const depth = 10_000;
  const host = createHost();
  const initial = host.change();
  let group = initial.group('0');
  for (let index = 1; index < depth; index++) group = initial.group(String(index), group);
  await host.apply(await host.plan(initial));
  expect(host.group(String(depth - 1))?.parentId).toBe(String(depth - 2));
  const change = host.change();
  change.removeGroup(host.group('0')!);
  await host.apply(await host.plan(change));
  expect(host.group(String(depth - 1))).toBeUndefined();
});

it('keeps committed membership and revision behind a parent removal transaction', async () => {
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  await using host = createHost();
  const initial = host.change();
  const groupChild = initial.group('child');
  initial.install(
    'owner',
    {
      plugin: definePlugin({
        name: 'owned.child',
        setup(context) {
          context.lifetime.defer(async () => {
            entered.resolve();
            await resume.promise;
          });
        },
      }),
    },
    groupChild,
  );
  await host.apply(await host.plan(initial));
  await host.start();
  const revision = host.stateRevision;
  const installation = host.installation('owner')!;
  const child = host.group('child')!;
  const change = host.change();
  change.remove(installation);
  const applying = host.apply(await host.plan(change));
  await entered.promise;
  expect(host.stateRevision).toBe(revision);
  expect(host.installation('owner')).toBe(installation);
  expect(host.group('child')).toBe(child);
  expect(
    host.diagnostics.get().installations.find((record) => record.id === installation.id)?.status,
  ).toBe('changing');
  resume.resolve();
  await applying;
  expect(host.stateRevision).toBe(revision + 1);
  expect(host.group('child')).toBe(child);
  expect(host.diagnostics.get().installations).toEqual([]);
});

it('includes empty descendants in an explicitly planned subtree removal', async () => {
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  await using host = createHost();
  const initial = host.change();
  const groupParent = initial.group('parent');
  initial.group('empty', groupParent);
  initial.install(
    'owner',
    {
      plugin: definePlugin({
        name: 'owned.parent',
        setup(context) {
          context.lifetime.defer(async () => {
            entered.resolve();
            await resume.promise;
          });
        },
      }),
    },
    groupParent,
  );
  await host.apply(await host.plan(initial));
  await host.start();
  const parent = host.group('parent')!;
  const child = host.group('empty')!;
  const change = host.change();
  change.removeGroup(parent);
  const removing = host.apply(await host.plan(change));
  await entered.promise;
  expect(host.group('parent')).toBe(parent);
  expect(host.group('empty')).toBe(child);
  resume.resolve();
  await removing;
  expect(host.group('parent')).toBeUndefined();
  expect(host.group('empty')).toBeUndefined();
  expect(child).toMatchObject({ id: 'empty', parentId: 'parent' });
});

it('rejects creation in a subtree removed by the same change in either command order', async () => {
  const host = createHost();
  const initial = host.change();
  const groupParent = initial.group('parent');
  initial.group('existing', groupParent);
  await host.apply(await host.plan(initial));
  const parent = host.group('parent')!;
  const existing = host.group('existing')!;
  for (const removalFirst of [true, false]) {
    const change = host.change();
    if (removalFirst) change.removeGroup(parent);
    change.group('grandchild', existing);
    if (!removalFirst) change.removeGroup(parent);
    await expect(host.plan(change)).rejects.toMatchObject({ code: 'CHANGE_CONFLICT' });
    expect(host.group('parent')).toBe(parent);
    expect(host.stateRevision).toBe(1);
  }
});
