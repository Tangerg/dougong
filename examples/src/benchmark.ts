import { performance } from 'node:perf_hooks';
import { computed, signal } from '@dougongjs/reactive';
import { createPlatform } from '@dougongjs/platform';
import {
  createHost,
  definePlugin,
  install,
  remove,
  replace,
  type Edit,
  type PluginContext,
} from 'dougong';
import { event, extensionPoint, service } from 'dougong/contracts';

const Items = extensionPoint<number>('benchmark/items');
const Tick = event<void>('benchmark/tick');
const serviceOf = (index: number) => service<number>(`benchmark/${index}`);

const results: Record<string, Record<string, string>> = {};

// The median of several rounds, in milliseconds.
async function measure<T>(
  column: string,
  name: string,
  operation: (input: T) => unknown,
  prepare: () => T | Promise<T>,
  rounds = 15,
) {
  const times: number[] = [];
  for (let round = 0; round < rounds; round++) {
    const input = await prepare();
    const started = performance.now();
    await operation(input);
    times.push(performance.now() - started);
  }
  const median = times.toSorted((a, b) => a - b)[rounds >> 1]!;
  (results[name] ??= {})[column] = median.toFixed(3);
}

for (const count of [100, 2000]) {
  const column = `${count} plugins`;
  let context!: PluginContext;
  // Chains of ten: every Plugin but the first of a chain needs the one before it.
  const plugins = Array.from({ length: count }, (_, index) =>
    definePlugin({
      name: `plugin-${index}`,
      requires: index % 10 ? { previous: serviceOf(index - 1) } : {},
      provides: { own: serviceOf(index) },
      setup(value) {
        context = value;
        value.contributions.add(Items, 'item', index);
        if (index % 20 === 0) value.events.on(Tick, () => {});
        return { own: index };
      },
    }),
  );
  const installed = async () => {
    const host = createHost();
    const edits = plugins.map((plugin, index) => install(`${index}`, { plugin }));
    await host.apply(await host.plan(edits));
    return host;
  };
  const running = async () => {
    const host = await installed();
    await host.start();
    return host;
  };
  await measure(column, 'install all', installed, () => {});
  await measure(column, 'start', (host) => host.start(), installed);
  await measure(column, 'stop', (host) => host.stop(), running);

  const host = await running();
  const items = host.contributions(Items);
  items.subscribe(() => items.get());
  const change = async (...edits: readonly Edit[]) => host.apply(await host.plan(edits));
  const last = { plugin: plugins[count - 1]! };
  const extra = { plugin: { name: 'extra', setup() {} } };
  await measure(
    column,
    'replace one',
    () => change(replace(`${count - 1}`, last)),
    () => {},
  );
  await measure(
    column,
    'install and remove one',
    async () => {
      await change(install('extra', extra));
      await change(remove('extra'));
    },
    () => {},
  );
  await measure(
    column,
    'emit an event',
    () => context.events.emit(Tick),
    () => {},
  );
  const contribution = context.contributions.add(Items, 'moving', 0);
  await measure(column, 'update a contribution', contribution.update, () => performance.now());
  await measure(
    column,
    'borrow a Service',
    () => host.use(serviceOf(5), (value) => value),
    () => {},
  );

  const platform = createPlatform({
    id: 'platform',
    host: await running(),
    apiVersion: '1.0.0',
    load: (name: string) => ({ name, setup() {} }),
  });
  const artifact = (name: string, revision: string) => ({
    revision,
    manifest: { name, version: '1.0.0' },
    reference: name,
  });
  platform.select(...plugins.map(({ name }) => artifact(name, '1')));
  await measure(
    column,
    'deliver all',
    () => platform.deliver({ event: 'startup' }),
    () => {},
    1,
  );
  await measure(
    column,
    'deliver an update',
    () => platform.deliver({ install: ['plugin-0'] }),
    () => platform.select(artifact('plugin-0', `${performance.now()}`)),
  );

  const [source, setSource] = signal(0);
  for (let index = 0; index < count; index++) {
    const derived = computed(() => source.get() + index);
    derived.subscribe(() => derived.get());
  }
  await measure(column, 'write a signal with a view each', setSource, () => performance.now());
}
console.table(results);
