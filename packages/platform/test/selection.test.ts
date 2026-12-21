import { createHost, type CancellationSignal } from 'dougong';
import { assert, expect, it, vi } from 'vitest';
import { installPlugin } from '../../../shared/test-support/plugins';
import { createPlatform } from '../src/index';
import { add, emptyPlugin, fixture } from './fixtures';

it('accepts a whole selection before notifying observers or cancelling superseded loading', async () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const cancelled: string[][] = [];
  const platform = createPlatform({
    id: 'selection',
    host: createHost(),
    apiVersion: '1.0.0',
    async load(name: string, signal: CancellationSignal) {
      signal.onAbort(() => {
        cancelled.push(
          Object.values(platform.diagnostics.get().registrations).map((registration) => {
            assert.isDefined(registration);
            return registration.name + '@' + registration.selectedOrigin.revision;
          }),
        );
      });
      entered.resolve();
      await release.promise;
      return emptyPlugin(name);
    },
  });
  const first = add(platform, 'left', 'left');
  const second = add(platform, 'right', 'right');
  const left = add(platform, 'left', 'left', '2.0.0');
  const right = add(platform, 'right', 'right', '2.0.0');
  const registrations = await platform.select([first, second]);
  const loading = platform.activate(registrations).catch((error: unknown) => error);
  await entered.promise;
  const observed: string[][] = [];
  const subscription = platform.diagnostics.subscribe(() => {
    observed.push(
      Object.values(platform.diagnostics.get().registrations).map((registration) => {
        assert.isDefined(registration);
        return registration.name + '@' + registration.selectedOrigin.revision;
      }),
    );
    if (platform.catalog.get('right', right.origin.revision)) platform.catalog.remove(right);
  });
  try {
    const selected = await platform.select([left, right]);
    expect(Object.isFrozen(selected)).toBe(true);
    expect(Object.isFrozen(selected[0])).toBe(true);
    expect(Reflect.set(selected[0], 'selectedArtifact', first)).toBe(false);
    expect(selected).toEqual(registrations);
    expect(selected.map((registration) => registration.selectedArtifact)).toEqual([left, right]);
    expect(selected.map((registration) => registration.snapshot?.selectionRevision)).toEqual([
      2, 2,
    ]);
    expect(observed).toEqual([['left@2.0.0', 'right@2.0.0']]);
    expect(cancelled).toEqual([observed[0], observed[0]]);
    expect(platform.catalog.get('right', right.origin.revision)).toBeUndefined();
    expect(await loading).toMatchObject({ code: 'SELECTION_SUPERSEDED' });
  } finally {
    subscription[Symbol.dispose]();
    release.resolve();
    await loading;
    await platform[Symbol.asyncDispose]();
  }
});

it('keeps a pending removal superseded after the original artifact is selected again', async () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const platform = createPlatform({
    id: 'reselection',
    host: createHost(),
    apiVersion: '1.0.0',
    async load(name: string) {
      entered.resolve();
      await release.promise;
      return emptyPlugin(name);
    },
  });
  const old = add(platform, 'retiring', 'retiring');
  const next = add(platform, 'retiring', 'retiring', '2.0.0');
  const [root, retiring] = await platform.select([add(platform, 'root', 'root'), old]);
  const activation = platform
    .activate([root], { remove: [retiring] })
    .catch((error: unknown) => error);
  try {
    await entered.promise;
    expect([root.snapshot?.status, retiring.snapshot?.status]).toEqual(['activating', 'removing']);
    await platform.select([next]);
    await platform.select([old]);
    release.resolve();
    expect(await activation).toMatchObject({ code: 'SELECTION_SUPERSEDED' });
    expect(retiring.selectedArtifact).toBe(old);
    expect(retiring.snapshot?.selectionRevision).toBe(3);
    expect(retiring.snapshot?.status).toBe('selected');
    expect(root.installation).toBeUndefined();
  } finally {
    release.resolve();
    await platform[Symbol.asyncDispose]();
  }
});

it('rejects an inherited artifact without committing the preceding selection', async () => {
  const { platform } = fixture();
  await using _platform = platform;
  const artifact = add(platform, 'owned', 'one');
  const inherited = add(platform, 'inherited', 'two');
  const input = [artifact];
  input.length = 2;
  Object.setPrototypeOf(input, [artifact, inherited]);
  await expect(platform.select(input)).rejects.toThrow('index 1');
  expect(platform.registrations()).toEqual([]);
});

it('rechecks the complete captured batch when the selection enters its queue', async () => {
  const { platform } = fixture();
  const original = add(platform, 'sample', 'one');
  const replacement = add(platform, 'sample', 'two', '2.0.0');
  const withdrawn = add(platform, 'withdrawn', 'withdrawn');
  const [registration] = await platform.select([original]);
  const before = platform.diagnostics.get();
  const changed = vi.fn<() => void>();
  using _subscription = platform.diagnostics.subscribe(changed);
  const selecting = platform.select([replacement, withdrawn]);
  platform.catalog.remove(withdrawn);
  try {
    await expect(selecting).rejects.toMatchObject({ code: 'ARTIFACT_UNAVAILABLE' });
    expect(registration.selectedArtifact).toBe(original);
    expect(registration.snapshot?.selectionRevision).toBe(1);
    expect(platform.registrations()).toEqual([registration]);
    expect(platform.diagnostics.get()).toBe(before);
    expect(changed).not.toHaveBeenCalled();
  } finally {
    await platform[Symbol.asyncDispose]();
  }
});

it('captures its input before queuing and returns the same positional membership', async () => {
  const { platform } = fixture();
  const first = add(platform, 'first', 'one');
  const second = add(platform, 'second', 'two');
  const replacement = add(platform, 'replacement', 'three');
  const input = [first, second];
  const reversed = [second, first];
  input[Symbol.iterator] = () => reversed.values();
  const selecting = platform.select(input);
  input[0] = replacement;
  input.length = 0;
  try {
    const registrations = await selecting;
    expect(registrations.map((registration) => registration.selectedArtifact)).toEqual([
      first,
      second,
    ]);
    expect(Object.isFrozen(registrations)).toBe(true);
  } finally {
    await platform[Symbol.asyncDispose]();
  }
});

it('rejects duplicate names before any selection', async () => {
  const { platform } = fixture();
  const first = add(platform, 'sample', 'one');
  const second = add(platform, 'sample', 'two', '2.0.0');
  try {
    await expect(platform.select([first, second])).rejects.toThrow(
      "Duplicate selected Registration 'sample'",
    );
    await expect(platform.select([first, first])).rejects.toThrow(
      "Duplicate selected Registration 'sample'",
    );
    expect(platform.registrations()).toEqual([]);
    await expect(platform.select([])).resolves.toEqual([]);
  } finally {
    await platform[Symbol.asyncDispose]();
  }
});

it('rejects a batch containing an unowned Artifact without selecting any member', async () => {
  const { platform } = fixture();
  const first = add(platform, 'first', 'one');
  const forged = { ...add(platform, 'second', 'two') } as never;
  try {
    await expect(platform.select([first, forged])).rejects.toMatchObject({
      code: 'ARTIFACT_UNAVAILABLE',
    });
    expect(platform.registrations()).toEqual([]);
  } finally {
    await platform[Symbol.asyncDispose]();
  }
});

it('starts subscription comparisons at the current snapshot and ignores unrelated Host changes', async () => {
  const { host, platform } = fixture();
  const artifact = add(platform, 'sample', 'one');
  await platform.select([artifact]);
  const changed = vi.fn<() => void>();
  using _subscription = platform.diagnostics.subscribe(changed);
  try {
    await installPlugin(host, { name: 'native', setup() {} });
    await platform.select([artifact]);
    expect(changed).not.toHaveBeenCalled();
    const before = platform.diagnostics.get();
    await platform.select([add(platform, 'sample', 'two', '2.0.0')]);
    expect(changed).toHaveBeenCalledOnce();
    expect(platform.diagnostics.get()).not.toBe(before);
    expect(before.registrations.sample?.selectedOrigin).toMatchObject({
      revision: '1.0.0',
    });
  } finally {
    await platform[Symbol.asyncDispose]();
  }
});

it('keeps unread Host and membership changes across narrower reselections', async () => {
  const { host, platform } = fixture([['first', emptyPlugin('first')]]);
  const original = add(platform, 'first', 'first');
  const [first, second] = await platform.select([original, add(platform, 'second', 'two')]);
  await platform.activate([first]);
  const before = platform.diagnostics.get();
  await host.start();
  await platform.select([add(platform, 'second', 'new', '2.0.0'), add(platform, 'third', 'three')]);
  const running = platform.diagnostics.get();
  expect(running.registrations.first?.execution).toBe('running');
  expect(running.registrations.second).toBe(second.snapshot);
  expect(running.registrations.third?.status).toBe('selected');

  await platform.activate([], { remove: [first] });
  const [replacement] = await platform.select([original]);
  await platform.select([add(platform, 'second', 'latest', '3.0.0')]);
  const after = platform.diagnostics.get();
  expect(Object.keys(after.registrations)).toEqual(['second', 'third', 'first']);
  expect(after.registrations.first).toBe(replacement.snapshot);
  expect(after.registrations.second).toBe(second.snapshot);
  expect(after.registrations.third).toBe(running.registrations.third);
  expect(before.registrations.first?.execution).toBe('stopped');
  expect(running.registrations.first?.execution).toBe('running');
  await platform[Symbol.asyncDispose]();
  await host.stop();
});

it('binds the selectable command to the Platform that issued it', async () => {
  const { platform } = fixture();
  const choose = platform.select;
  const artifact = add(platform, 'sample', 'module');
  expect((await choose([artifact]))[0].selectedArtifact).toBe(artifact);
  await platform[Symbol.asyncDispose]();
});
