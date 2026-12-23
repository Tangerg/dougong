import { createHost, definePlugin, install } from 'dougong';
import { service } from 'dougong/contracts';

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
