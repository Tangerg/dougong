import { createHost, definePlugin, type LifetimeSnapshot, type Task } from 'dougong';
import { extensionPoint, service } from 'dougong/contracts';
import type { ExampleResult } from './example.ts';

interface Panel {
  readonly id: string;
}
interface Workbench {
  readonly title: string;
}
const PANELS = extensionPoint<Panel>('examples/diagnostics/panels');
const WORKBENCH = service<Workbench>('examples/diagnostics/workbench');

function describe(node: LifetimeSnapshot): string {
  const own = `${node.label}[${node.phase} p${node.publications} t${node.tasks} k${node.cleanups}]`;
  return node.children.length ? `${own}(${node.children.map(describe).join(', ')})` : own;
}

export async function diagnostics(): Promise<ExampleResult> {
  const gate = Promise.withResolvers<void>();
  let indexing!: Task<void>;
  const workbenchPlugin = definePlugin({
    name: 'examples.diagnostics.workbench',
    provides: { workbench: WORKBENCH },
    setup({ lifetime, contributions }) {
      const panel: Panel = { id: 'outline' };
      contributions.add(PANELS, panel.id, panel);
      const session = lifetime.child('session');
      session.defer(() => undefined);
      indexing = lifetime.spawn(() => gate.promise);
      return { workbench: { title: 'Workbench' } };
    },
  });
  const shellPlugin = definePlugin({
    name: 'examples.diagnostics.shell',
    requires: { workbench: WORKBENCH, panels: PANELS },
    setup: () => undefined,
  });
  await using host = createHost({ name: 'diagnostics' });
  const initial = host.change();
  initial.install('workbench', { plugin: workbenchPlugin });
  initial.install('shell', { plugin: shellPlugin });
  await host.apply(await host.plan(initial));
  await host.start();
  const snapshot = host.diagnostics.get();
  const workbench = () => {
    const instance = host.instances.get().find((item) => item.installation === 'workbench');
    if (!instance) throw new Error('The Host does not own a workbench Instance');
    return instance.lifetime;
  };
  let commits = 0;
  let resourceChanges = 0;
  const watchingCommits = host.diagnostics.subscribe(() => commits++);
  const watchingResources = host.instances.subscribe(() => resourceChanges++);
  const busy = workbench();
  gate.resolve();
  await indexing.result;
  const settled = workbench();
  watchingCommits[Symbol.dispose]();
  watchingResources[Symbol.dispose]();
  const observed = `${resourceChanges} resource and ${commits} commit`;
  await host.stop();
  const stopped = host.diagnostics.get();
  return {
    title: 'Reading the running system without being able to steer it',
    facts: [
      `The snapshot reported ${snapshot.installations.length} Installations at '${snapshot.status}', state revision ${snapshot.stateRevision}.`,
      `Ownership is a labeled tree: ${describe(busy)}.`,
      `The task finished and detached itself: tasks ${busy.tasks} → ${settled.tasks}, with the plugin still active.`,
      `Finishing it delivered ${observed} notifications: running work never invents a state revision.`,
      `After stop the Host is '${stopped.status}' with ${stopped.installations.length} declarations and ${host.instances.get().length} Instances.`,
    ],
  };
}
