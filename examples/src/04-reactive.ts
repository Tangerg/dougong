// A connection follows a value: when the address changes, it is closed and opened again.
import { batch, computed, signal } from '@dougongjs/reactive';
import { createHost, definePlugin, install, observe } from 'dougong';

const [server, setServer] = signal('api.example');
const [account, setAccount] = signal('alice');
const address = computed(() => `${server.get()}/${account.get()}`);
const reconnected = Promise.withResolvers<void>();

const connection = definePlugin({
  name: 'connection',
  setup(context) {
    observe(context.lifetime, address, (current, lifetime) => {
      console.log(`connect to ${current}`);
      lifetime.defer(() => console.log(`disconnect from ${current}`));
      if (current === 'edge.example/bob') reconnected.resolve();
    });
  },
});

const host = createHost();
await host.apply(await host.plan([install('connection', { plugin: connection })]));
await host.start();
// Two writes, but only one new connection.
batch(() => {
  setServer('edge.example');
  setAccount('bob');
});
await reconnected.promise;
await host.stop();

// Output:
// connect to api.example/alice
// disconnect from api.example/alice
// connect to edge.example/bob
// disconnect from edge.example/bob
