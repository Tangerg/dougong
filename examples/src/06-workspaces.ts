// Every workspace has the same Plugins, but Services of its own.
import { createHost, definePlugin, install, remove, type Edit } from 'dougong';
import { service } from 'dougong/contracts';

interface Store {
  readonly root: string;
}
// A family of Contracts: one type, and one id for each workspace.
const storeOf = (workspace: string) => service<Store>(`examples/${workspace}/store`);

// What belongs together is a list of edits.
function workspace(name: string, root: string): Edit[] {
  const Store = storeOf(name);
  const store = definePlugin({
    name: 'store',
    provides: { store: Store },
    setup: () => ({ store: { root } }),
  });
  const page = definePlugin({
    name: 'page',
    requires: { store: Store },
    setup({ dependencies, lifetime, metadata }) {
      console.log(`${metadata.installationId} shows ${dependencies.store.root}`);
      lifetime.defer(() => console.log(`${metadata.installationId} closes`));
    },
  });
  return [install(`${name}/store`, { plugin: store }), install(`${name}/page`, { plugin: page })];
}

const host = createHost();
await host.start();
await host.apply(await host.plan([...workspace('work', '/work'), ...workspace('home', '/home')]));

const closing = host.diagnostics
  .get()
  .installations.filter(({ id }) => id.startsWith('work/'))
  .map(({ id }) => remove(id));
await host.apply(await host.plan(closing));
console.log(`home is still at ${host.use(storeOf('home'), ({ root }) => root)}`);
await host.stop();

// Output:
// work/page shows /work
// home/page shows /home
// work/page closes
// home is still at /home
// home/page closes
