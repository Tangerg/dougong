// One Plugin provides a Service, another requires it, and the application borrows it.
import { createHost, definePlugin, install } from 'dougong';
import { service } from 'dougong/contracts';

// A Contract is all that provider and consumer share. It can carry the name of its type.
interface Clock {
  now(): string;
}
const Clock = service<Clock>('examples/clock');

const clock = definePlugin({
  name: 'clock',
  provides: { clock: Clock },
  setup: () => ({ clock: { now: () => '09:30' } }),
});

const greeter = definePlugin({
  name: 'greeter',
  requires: { clock: Clock },
  setup({ dependencies }) {
    console.log(`The greeter starts at ${dependencies.clock.now()}`);
  },
});

const host = createHost();
// The provider starts first, whatever the order of installation.
const plan = await host.plan([
  install('greeter', { plugin: greeter }),
  install('clock', { plugin: clock }),
]);
await host.apply(plan);
await host.start();
console.log(`The application reads ${host.use(Clock, (borrowed) => borrowed.now())}`);
await host.stop();

// Output:
// The greeter starts at 09:30
// The application reads 09:30
