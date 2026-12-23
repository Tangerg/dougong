import { computed, signal } from '@dougongjs/reactive';
import { createPlatform } from '@dougongjs/platform';
import { createHost, definePlugin, DougongError, install, observe } from 'dougong';
import { service } from 'dougong/contracts';

// Uses every package together, the way an application installs them.

function assertEqual(actual: unknown, expected: unknown) {
  if (actual !== expected) throw new Error(`Expected ${String(expected)}, found ${String(actual)}`);
}

const Greeting = service<(name: string) => string>('consumer/greeting');
const [greeting, setGreeting] = signal('Hello');
const released: string[] = [];

const greeter = definePlugin({
  name: 'greeter',
  provides: { greeting: Greeting },
  setup({ lifetime }) {
    observe(lifetime, greeting, (value, scope) => {
      scope.defer(() => released.push(value));
    });
    return { greeting: (name) => `${greeting.get()}, ${name}` };
  },
});

const host = createHost();
// Only follows the Host if both use the same copy of the package.
const status = computed(() => host.diagnostics.get().status);
const statuses: string[] = [];
status.subscribe(() => statuses.push(status.get()));
await host.apply(await host.plan([install('greeter', { plugin: greeter })]));
await host.start();
assertEqual(
  host.use(Greeting, (greet) => greet('reader')),
  'Hello, reader',
);
setGreeting('Welcome');
assertEqual(
  host.use(Greeting, (greet) => greet('reader')),
  'Welcome, reader',
);

const platform = createPlatform({
  id: 'extensions',
  host,
  apiVersion: '1.0.0',
  load: (name: string) => ({ name, setup() {} }),
});
platform.select({
  revision: '1',
  manifest: { name: 'extension', version: '1.0.0' },
  reference: 'extension',
});
const installed = computed(() => platform.diagnostics.get()[0]?.installed?.revision);
installed.subscribe(() => {});
await platform.deliver({ event: 'startup' });
assertEqual(installed.get(), '1');
try {
  platform.preview({ install: ['missing'] });
} catch (error) {
  assertEqual(error instanceof DougongError && error.code, 'ARTIFACT_NOT_SELECTED');
}

await host.stop();
assertEqual(released.join(), 'Hello,Welcome');
assertEqual(statuses.join(), 'changing,stopped,starting,running,changing,running,stopping,stopped');
console.log('The packed packages work together');
