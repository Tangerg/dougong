import { computed } from '@dougongjs/reactive';
import { describe, expect, it, vi } from 'vitest';
import {
  createHost,
  definePlugin,
  install,
  remove,
  replace,
  type Contribution,
  type ContributionOperations,
  type ContributionView,
  type Host,
  type LifetimeContext,
} from 'dougong';
import { extensionPoint } from 'dougong/contracts';
import { change, runningHost, runningPlugin } from '../../../shared/test-support/hosts';

const Commands = extensionPoint<string>('contributions/commands');
const Panels = extensionPoint<string>('contributions/panels');

const contributing = (name: string, ...values: readonly string[]) =>
  definePlugin({
    name,
    setup({ contributions }) {
      for (const value of values) contributions.add(Commands, value, value);
    },
  });
const valuesOf = (view: ContributionView<string>) => view.get().map(({ value }) => value);

it('appears with the commit and disappears as soon as a command begins to stop its Plugin', async () => {
  const host = await runningHost([
    install('one', { plugin: contributing('one', 'open', 'close') }),
    install('two', { plugin: contributing('two', 'print') }),
  ]);
  const commands = host.contributions(Commands);
  expect(commands.get()).toEqual([
    { installation: 'one', key: 'open', value: 'open' },
    { installation: 'one', key: 'close', value: 'close' },
    { installation: 'two', key: 'print', value: 'print' },
  ]);

  const seen: string[][] = [];
  commands.subscribe(() => seen.push(valuesOf(commands)));
  await change(host, replace('one', { plugin: contributing('one', 'save') }));
  await change(host, install('three', { plugin: contributing('three', 'quit') }));
  const [save] = commands.get();
  const stopping = host.stop();
  expect(() => commands.use(save!, () => {})).toThrow(
    expect.objectContaining({ code: 'CONTRIBUTION_UNAVAILABLE' }),
  );
  await stopping;
  expect(seen).toEqual([['print'], ['save', 'print'], ['save', 'print', 'quit'], []]);
});

it('shows what a setup has changed once it has succeeded, and nothing if it fails', async () => {
  const host = await runningHost([install('one', { plugin: contributing('one', 'open') })]);
  const commands = host.contributions(Commands);
  const seen: string[][] = [];
  commands.subscribe(() => seen.push(valuesOf(commands)));
  const during: string[][] = [];
  const printing = (outcome: () => Promise<void>) =>
    definePlugin({
      name: 'two',
      async setup({ contributions }) {
        contributions.add(Commands, 'print', 'print').update('print…');
        during.push(valuesOf(commands));
        await outcome();
      },
    });
  const failing = printing(() => Promise.reject(new Error('setup')));
  await expect(change(host, install('two', { plugin: failing }))).rejects.toThrow('two');
  expect(seen).toEqual([]);
  await change(host, install('two', { plugin: printing(() => Promise.resolve()) }));
  expect(during).toEqual([['open'], ['open']]);
  expect(seen).toEqual([['open', 'print…']]);
});

it('never blocks a command by being displayed', async () => {
  const host = await runningHost([install('one', { plugin: contributing('one', 'open') })]);
  const commands = host.contributions(Commands);
  let displayed = commands.get();
  commands.subscribe(() => (displayed = commands.get()));
  await change(host, replace('one', { plugin: contributing('one', 'print') }));
  expect(displayed).toMatchObject([{ value: 'print' }]);
  await change(host, remove('one'));
  expect(displayed).toEqual([]);
});

it('changes in place and only for its own extension point', async () => {
  const { host, context } = await runningPlugin();
  const { contributions } = context;
  const open = contributions.add(Commands, 'open', 'Open');
  contributions.add(Commands, 'close', 'Close');
  const commands = host.contributions(Commands);
  const before = commands.get();
  const listener = vi.fn<() => void>();
  for (const source of [commands, computed(() => valuesOf(commands))]) source.subscribe(listener);

  const panel = contributions.add(Panels, 'open', 'Panel');
  panel.update('Other panel');
  panel.remove();
  expect(listener).not.toHaveBeenCalled();
  expect(commands.get()).toBe(before);
  expect(host.contributions(Commands)).toBe(commands);

  open.update('Open…');
  expect(valuesOf(commands)).toEqual(['Open…', 'Close']);
  expect(commands.get()[1]).toBe(before[1]);
  expect(before[0]).toMatchObject({ value: 'Open' });
  expect(listener).toHaveBeenCalledTimes(2);
});

describe('a listener that changes what a commit has just brought', () => {
  let open!: Contribution<string>;
  const plugin = definePlugin({
    name: 'one',
    setup({ contributions }) {
      open = contributions.add(Commands, 'open', 'Open');
    },
  });
  async function startedWith(listeners: (host: Host) => ReadonlyArray<() => void>) {
    const host = createHost();
    await change(host, install('one', { plugin }));
    for (const listener of listeners(host))
      host.diagnostics.subscribe(() => {
        if (host.diagnostics.get().status === 'running') listener();
      });
    await host.start();
    return host;
  }
  const write = () => open.update('Open…');

  it('lets everyone who follows the contributions see both', async () => {
    const seen: string[][] = [];
    await startedWith((host) => {
      const commands = host.contributions(Commands);
      commands.subscribe(() => seen.push(valuesOf(commands)));
      return [write];
    });
    expect(seen).toEqual([['Open'], ['Open…']]);
  });

  it.each(['first', 'last'])(
    'is not ahead of others that only read, if it runs %s',
    async (position) => {
      const seen: string[][] = [];
      const host = await startedWith((started) => {
        const firstRead = () => seen.push(valuesOf(started.contributions(Commands)));
        return position === 'first' ? [write, firstRead] : [firstRead, write];
      });
      expect(seen).toEqual([['Open']]);
      expect(valuesOf(host.contributions(Commands))).toEqual(['Open…']);
    },
  );
});

it('names one contribution by its key until it is removed', async () => {
  const { host, context } = await runningPlugin();
  const { contributions, lifetime } = context;
  const commands = host.contributions(Commands);
  const child = lifetime.child('window');
  expect(commands.get()).toEqual([]);
  contributions.add(extensionPoint('contributions'), 'commands/open', 'elsewhere');
  const first = contributions.add(Commands, 'open', 'first', child);
  expect(valuesOf(commands)).toEqual(['first']);
  expect(() => contributions.add(Commands, 'open', 'second')).toThrow(
    "'subject' already contributes 'open' to 'contributions/commands'",
  );
  await child.dispose();
  expect(commands.get()).toEqual([]);

  const second = contributions.add(Commands, 'open', 'second');
  first.update('late');
  first.remove();
  expect(valuesOf(commands)).toEqual(['second']);
  second.remove();
  second.update('late');
  expect(commands.get()).toEqual([]);
  expect(() => contributions.add(Commands, 'open', 'third', child)).toThrow(
    expect.objectContaining({ code: 'LIFETIME_DISPOSED' }),
  );
});

it('leaves nothing behind when a listener closes the owner at once', async () => {
  const { host, context } = await runningPlugin();
  const child = context.lifetime.child('window');
  const commands = host.contributions(Commands);
  const listener = vi.fn(() => void child.dispose());
  commands.subscribe(listener);
  context.contributions.add(Commands, 'open', 'Open', child);
  expect(listener).toHaveBeenCalled();
  expect(commands.get()).toEqual([]);
});

it('lends the current value and holds its Plugin until the borrower has finished', async () => {
  let contributions!: ContributionOperations;
  let lifetime!: LifetimeContext;
  const plugin = definePlugin({
    name: 'one',
    setup(context) {
      ({ contributions, lifetime } = context);
    },
  });
  const host = await runningHost([install('one', { plugin })]);
  const child = lifetime.child('window');
  const open = contributions.add(Commands, 'open', 'Open', child);
  const commands = host.contributions(Commands);
  const [entry] = commands.get();
  open.update('Open…');
  expect(commands.use(entry!, (value) => value.length)).toBe(5);

  const finish = Promise.withResolvers<string>();
  const borrowing = commands.use(entry!, () => finish.promise);
  expect(host.inspect()).toMatchObject([{ lifetime: { work: 1, children: [{ work: 1 }] } }]);
  await expect(change(host, remove('one'))).rejects.toMatchObject({ code: 'HOST_BUSY' });
  const disposal = child.dispose();
  expect(() => commands.use(entry!, () => {})).toThrow(
    expect.objectContaining({
      code: 'CONTRIBUTION_UNAVAILABLE',
      details: { contract: 'contributions/commands', installations: ['one'] },
    }),
  );
  finish.resolve('done');
  await expect(borrowing).resolves.toBe('done');
  await disposal;
  await change(host, remove('one'));
});

it('lets a Plugin follow others without outliving itself or hiding its failures', async () => {
  const onError = vi.fn<() => void>();
  const failure = new Error('listener');
  const listener = vi.fn(() => {
    throw failure;
  });
  let commands!: ContributionView<string>;
  const palette = definePlugin({
    name: 'palette',
    requires: { commands: Commands },
    setup({ dependencies }) {
      ({ commands } = dependencies);
      commands.subscribe(listener);
      commands.subscribe(() => {})();
    },
  });
  const host = await runningHost([install('palette', { plugin: palette })], { onError });
  await change(host, install('one', { plugin: contributing('one', 'open') }));
  expect(valuesOf(commands)).toEqual(['open']);
  expect(listener).toHaveBeenCalledOnce();
  expect(onError).toHaveBeenCalledExactlyOnceWith({ installation: 'palette', error: failure });

  await change(host, remove('palette'));
  await change(host, remove('one'));
  expect(listener).toHaveBeenCalledOnce();
  expect(() => commands.subscribe(listener)).toThrow(
    expect.objectContaining({ code: 'LIFETIME_DISPOSED' }),
  );
});
