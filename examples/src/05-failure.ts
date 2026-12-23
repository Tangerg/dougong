// A change that fails leaves the application as it was before.
import { configure, createHost, definePlugin, DougongError, install, type Edit } from 'dougong';
import { service } from 'dougong/contracts';
import { z } from 'zod';

const Cache = service<{ readonly capacity: number }>('examples/cache');

const cache = definePlugin({
  name: 'cache',
  configuration: z.object({ capacity: z.number().int().positive().default(64) }),
  provides: { cache: Cache },
  setup: (_context, { capacity }) => ({ cache: { capacity } }),
});

const exporter = definePlugin({
  name: 'exporter',
  requires: { cache: Cache },
  setup({ dependencies }) {
    console.log(`export with a capacity of ${dependencies.cache.capacity}`);
    throw new Error('The printer is offline');
  },
});

const host = createHost();

async function change(...edits: readonly Edit[]) {
  try {
    await host.apply(await host.plan(edits));
  } catch (error) {
    if (!(error instanceof DougongError)) throw error;
    const reason = error.cause instanceof Error ? error.cause.message : error.message;
    console.log(`${error.code}: ${reason}`);
  }
  console.log(`capacity ${host.use(Cache, ({ capacity }) => capacity)}`);
}

await host.start();
await change(install('cache', { plugin: cache, configuration: {} }));
// A plan refuses a wrong configuration before anything stops.
await change(configure('cache', { capacity: 0 }));
// Here the larger cache runs already when the exporter fails.
await change(configure('cache', { capacity: 128 }), install('exporter', { plugin: exporter }));
await host.stop();

// Output:
// capacity 64
// CONFIGURATION_INVALID: The configuration of 'cache' is invalid:
//   - Too small: expected number to be >0
// capacity 64
// export with a capacity of 128
// TRANSITION_FAILED: The printer is offline
// capacity 64
