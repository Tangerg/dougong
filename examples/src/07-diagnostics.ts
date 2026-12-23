// The Host shows what is installed, and what each Instance still holds.
import { setTimeout } from 'node:timers/promises';
import { createHost, definePlugin, install, waitForResult, type LifetimeSnapshot } from 'dougong';

const search = definePlugin({
  name: 'search',
  setup({ lifetime }) {
    lifetime.defer(() => {});
    lifetime.child('index').spawn(() => setTimeout(200));
  },
});

function describe(
  { label, phase, work, cleanups, children }: LifetimeSnapshot,
  indent = '',
): string {
  const line = `${indent}${label}: ${phase}, ${work} running, ${cleanups} to clean up`;
  return [line, ...children.map((child) => describe(child, `${indent}  `))].join('\n');
}

const host = createHost();
host.diagnostics.subscribe(() => {
  const { status, revision, installations } = host.diagnostics.get();
  console.log(`${status}, revision ${revision}, ${installations.length} installed`);
});
await host.apply(await host.plan([install('search', { plugin: search })]));
await host.start();

const stopping = host.stop();
// Stopping waits as long as it takes. Whoever does not want to can look at what is left.
await waitForResult(AbortSignal.timeout(10), () => stopping).catch(() => {
  for (const { lifetime } of host.inspect()) console.log(describe(lifetime));
});
await stopping;
console.log(`${host.inspect().length} Instances left`);

// Output:
// changing, revision 0, 0 installed
// stopped, revision 1, 1 installed
// starting, revision 1, 1 installed
// running, revision 2, 1 installed
// stopping, revision 2, 1 installed
// search@1: disposing, 0 running, 1 to clean up
//   index: disposing, 1 running, 0 to clean up
// stopped, revision 3, 1 installed
// 0 Instances left
