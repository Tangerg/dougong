import { createHost, definePlugin, observe } from 'dougong';
import { batch, computed, signal } from '@dougongjs/reactive';
import type { ExampleResult } from './example.ts';

export async function reactiveLifetime(): Promise<ExampleResult> {
  const [origin, setOrigin] = signal('https://api.example');
  const [account, setAccount] = signal('alice');
  const endpoint = computed(() => `${origin.get()}/events/${account.get()}`);
  const trace: string[] = [];
  const rebuilt = Promise.withResolvers<void>();

  const connectionPlugin = definePlugin({
    name: 'examples.reactive.connection',
    setup(context) {
      observe(context.lifetime, endpoint, (url, lifetime) => {
        trace.push(`connect:${url}`);
        lifetime.defer(() => trace.push(`disconnect:${url}`));
        if (url === 'https://edge.example/events/bob') rebuilt.resolve();
      });
    },
  });

  await using host = createHost({ name: 'reactive-lifetime' });
  const initial = host.change();
  initial.install('connection', { plugin: connectionPlugin });
  await host.apply(await host.plan(initial));
  await host.start();

  batch(() => {
    setOrigin('https://edge.example');
    setAccount('bob');
  });
  await rebuilt.promise;

  const connects = trace.filter((entry) => entry.startsWith('connect:')).length;
  await host.stop();
  const disconnects = trace.filter((entry) => entry.startsWith('disconnect:')).length;

  return {
    title: 'Values change, resources are rebuilt',
    facts: [
      `Two writes inside one batch() produced ${connects - 1} rebuild, not two.`,
      'observe() disposed the previous child Lifetime before building the next one.',
      `Every connection was closed: ${connects} opened, ${disconnects} closed.`,
      `Lifecycle trace: ${trace.join(' → ')}.`,
    ],
  };
}
