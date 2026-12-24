import { expect, it } from 'vitest';
import {
  createHost,
  definePlugin,
  install,
  remove,
  replace,
  waitForResult,
  type LifetimeContext,
  type PluginContext,
} from 'dougong';
import { event, extensionPoint, service } from 'dougong/contracts';
import { expectCollected } from '../../../shared/test-support/garbage';
import { change, runningHost, runningPlugin } from '../../../shared/test-support/hosts';

const Provided = service<object>('memory/provided');
const Window = service<LifetimeContext>('memory/window');
const Panels = extensionPoint<object>('memory/panels');
const Changed = event<object>('memory/changed');

function tracked(references: Record<string, WeakRef<object>>, name: string) {
  const value = { name };
  references[name] = new WeakRef(value);
  return value;
}

it('lets go of everything a replaced Instance held while the Host keeps running', async () => {
  const references: Record<string, WeakRef<object>> = {};
  const subject = () => {
    const hold = (name: string) => tracked(references, name);
    return definePlugin({
      name: 'subject',
      requires: { window: Window, panels: Panels },
      provides: { provided: Provided },
      setup(context) {
        const { dependencies, lifetime, events, contributions } = context;
        references['context'] = new WeakRef(context);
        const [listener, guest, subscriber, cleanup] = [
          hold('listener'),
          hold('listener of the window'),
          hold('subscriber'),
          hold('cleanup'),
        ];
        events.on(Changed, () => listener);
        events.on(Changed, () => guest, dependencies.window);
        dependencies.panels.subscribe(() => subscriber);
        lifetime.defer(() => cleanup);
        contributions.add(Panels, 'panel', hold('contribution'));
        contributions.add(Panels, 'title', hold('title of the window'), dependencies.window);
        return { provided: hold('service') };
      },
    });
  };
  const windows = definePlugin({
    name: 'windows',
    provides: { window: Window },
    setup: ({ lifetime }) => ({ window: lifetime.child('window') }),
  });
  const consumer = definePlugin({
    name: 'consumer',
    requires: { provided: Provided },
    setup() {},
  });
  const host = await runningHost([
    install('windows', { plugin: windows }),
    install('subject', { plugin: subject() }),
    install('consumer', { plugin: consumer }),
  ]);
  const { signal } = new AbortController();
  const panels = host.contributions(Panels);
  panels.subscribe(() => panels.get());
  const before = host.diagnostics.get();
  const plan = await host.plan(
    [
      replace('subject', {
        plugin: definePlugin({
          name: 'successor',
          provides: { provided: Provided },
          setup: () => ({ provided: {} }),
        }),
      }),
    ],
    signal,
  );
  await host.apply(plan, signal);
  const keptByApplication = { before, plan, signal, panels };
  await expectCollected(references);
  expect(keptByApplication).toEqual({ before, plan, signal, panels });
  await host.stop();
});

it('lets go of what others have used of a Plugin, even if nobody asks the Host again', async () => {
  const references: Record<string, WeakRef<object>> = {};
  const host = await runningHost([
    install('provider', {
      plugin: definePlugin({
        name: 'provider',
        provides: { provided: Provided },
        setup({ contributions }) {
          contributions.add(Panels, 'panel', tracked(references, 'contribution'));
          return { provided: tracked(references, 'service') };
        },
      }),
    }),
  ]);
  host.use(Provided, () => {});
  const panels = host.contributions(Panels);
  panels.subscribe(() => {})();
  expect(panels.get()).toHaveLength(1);
  await change(host, remove('provider'));
  await expectCollected(references);
  expect(panels.get()).toEqual([]);
  await host.stop();
});

it('keeps nothing for an extension point that nobody uses any more', async () => {
  const { host, context } = await runningPlugin();
  const references: Record<string, WeakRef<object>> = {};
  (() => {
    const Window = extensionPoint<object>('memory/window');
    const view = host.contributions(Window);
    references['view'] = new WeakRef(view);
    const stopFollowing = view.subscribe(() => view.get());
    const title = context.contributions.add(Window, 'title', tracked(references, 'title'));
    title.update(tracked(references, 'next title'));
    title.remove();
    stopFollowing();
  })();
  await expectCollected(references);
  await host.stop();
});

it('lets go of what a running Plugin has finished with', async () => {
  const { host, context } = await runningPlugin();
  const references: Record<string, WeakRef<object>> = {};
  await (async ({ lifetime, events, contributions }: PluginContext) => {
    const hold = (name: string) => tracked(references, name);
    const [task, listener, value, cleanup] = [
      hold('task'),
      hold('listener'),
      hold('value'),
      hold('cleanup'),
    ];
    await lifetime.track(() => hold('result'));
    await waitForResult(lifetime.signal, () => hold('awaited'));
    await lifetime.spawn(() => task)();
    events.on(Changed, () => listener)();
    const panel = contributions.add(Panels, 'panel', value);
    host.contributions(Panels).get();
    panel.remove();
    const child = lifetime.child('window');
    references['child'] = new WeakRef(child);
    child.defer(() => cleanup);
    await child.dispose();
  })(context);
  await expectCollected(references);
  await host.stop();
});

it('is not kept alive by the signal of its caller', async () => {
  const { signal } = new AbortController();
  const references: Record<string, WeakRef<object>> = {};
  await (async () => {
    const host = createHost();
    references['host'] = new WeakRef(host);
    await change(host, install('plugin', { plugin: { name: 'plugin', setup() {} } }));
    await host.start(signal);
  })();
  await expectCollected(references);
  expect(signal.aborted).toBe(false);
});
