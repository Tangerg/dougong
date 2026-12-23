import {
  createCancellation,
  createHost,
  definePlugin,
  DougongError,
  observe,
  RecordedFailure,
  retainContributions,
  type ChildLifetime,
  type LifetimeContext,
} from 'dougong';
import { ACTIONS, GREETING, OPTIONAL_REMOTE, REMOTE } from './contracts.mjs';
import { waitForResult } from 'dougong/advanced';
import { bridge, computed, signal } from '@dougongjs/reactive';
import { createPlatform, memoryLoader } from '@dougongjs/platform';

// Packing can break entry points and the single Core module that every package shares.

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

let owner!: LifetimeContext;
let child!: ChildLifetime;
let update!: (run: () => string) => void;
let released = 0;
const greeting = definePlugin({
  name: 'consumer.greeting',
  provides: { greeting: GREETING },
  setup({ lifetime, contributions, logger }) {
    logger.info('installing greeting');
    owner = lifetime;
    child = lifetime.child('consumer-work');
    using _temporary = contributions.add(ACTIONS, 'temporary', () => 'temporary');
    update = contributions.add(ACTIONS, 'hello', () => 'hello', child).update;
    lifetime.use({
      [Symbol.dispose]() {
        released++;
      },
    });
    return { greeting: { greet: (name) => `Hello, ${name}` } };
  },
});
const host = createHost();
const initial = host.change();
const installed = initial.install('greeting', { plugin: greeting, origin: { revision: 'first' } });
await host.apply(await host.plan(initial));
await host.start();
const identity = { ...installed };
assert(
  identity.id === 'greeting'
    && 'groupId' in identity
    && !('status' in identity)
    && !('origin' in identity),
  'Spreading an Installation captured live execution state',
);
assert(
  Object.isFrozen(installed)
    && installed.status === 'running'
    && installed.origin?.revision === 'first',
  'The Installation cannot read its committed execution',
);
const greetingText: string = host.useSync(GREETING, (service) => service.greet('reader'));
assert(greetingText === 'Hello, reader', 'Cannot read a synchronous service');
assert(host.useSync(OPTIONAL_REMOTE, (remote) => remote?.value) === undefined, 'Unexpected remote');
await host.use(OPTIONAL_REMOTE, (value) => assert(value === undefined, 'Unexpected provider'));

const actions = host.contributions(ACTIONS);
{
  using pinned = actions.retain(actions.get()[0])!;
  using selection = retainContributions(
    actions,
    (rows) => rows,
    () => {},
  );
  const [previous] = selection.get();
  update(() => 'updated');
  const [current] = selection.get();
  assert(
    previous.entry === pinned.entry && pinned.value() === 'hello',
    'Lost a pinned publication',
  );
  assert(current.entry !== previous.entry && current.entry === actions.get()[0], 'Lost an update');
  assert(current.entry.key === 'hello' && current.value() === 'updated', 'Wrong selection');
}
assert(
  (await actions.use(actions.get()[0], (run) => run())) === 'updated',
  'Cannot borrow a listed contribution',
);
let childReleases = 0;
{
  await using scoped = child;
  await using task = scoped.spawn(() => 'finished');
  assert((await task.result) === 'finished', 'Packed task did not complete');
  await scoped.acquire(() => ({
    [Symbol.dispose]() {
      childReleases++;
    },
  }));
}
assert(
  actions.get().length === 0 && childReleases === 1,
  'Closing a child Lifetime must withdraw its contribution and release its resource',
);
assert(
  (await host.use(GREETING, (value) => value.greet('consumer'))) === 'Hello, consumer',
  'Packed core cannot provide a borrowed service',
);

const [source, setSource] = signal(2);
assert(!('set' in source), 'A shared signal exposes its writer');
const updates: number[] = [];
owner.use(source.subscribe(() => updates.push(source.get())));
const local = owner.use(bridge(source));
const doubled = computed(() => local.get() * 2);
setSource(3);
assert(doubled.get() === 6, 'Packed reactive cannot bridge a signal into a Lifetime');
const seen = Promise.withResolvers<number>();
observe(owner, source, (value) => {
  if (value !== 3) seen.resolve(value);
});
setSource(4);
assert((await seen.promise) === 4, 'Observation failed to switch owners');
const controller = createCancellation();
let aborted = 0;
controller.signal.onAbort(() => aborted++)[Symbol.dispose]();
controller.signal.onAbort(() => aborted++);
controller.abort();
assert(aborted === 1, 'Packed Core cannot observe cancellation');
assert(
  (await waitForResult(controller.signal, () => 1).catch((error: unknown) => error))
    === controller.signal.reason,
  'Packed advanced entry lost cancellation',
);

const remote = definePlugin({
  name: 'consumer.remote',
  requires: { greeting: GREETING },
  provides: { remote: REMOTE },
  setup({ dependencies }) {
    return { remote: { value: dependencies.greeting.greet('remote') } };
  },
});
const platform = createPlatform({
  id: 'consumer-delivery',
  host,
  apiVersion: '1.0.0',
  load: memoryLoader<string>([['module', remote]]),
});
const artifact = {
  revision: 'remote-content-1',
  manifest: { name: remote.name, version: '1.0.0' },
  reference: 'module',
};
const [selected] = await platform.select([platform.catalog.add(artifact)]);
const delivery = createCancellation(platform.sessionSignal());
await platform.activate([selected]);
assert(
  (await host.use(REMOTE, (value) => value.value)) === 'Hello, remote',
  'Packed Platform activation did not use the packed core',
);
let duplicate: unknown;
try {
  platform.catalog.add(artifact);
} catch (error) {
  duplicate = error;
}
assert(
  duplicate instanceof DougongError,
  "Platform errors must extend the application's DougongError",
);

await platform[Symbol.asyncDispose]();
assert(delivery.signal.aborted, 'Packed Platform disposal did not cancel queued work');
assert(platform.diagnostics.get().status === 'disposed', 'Platform did not finish disposal');
await host[Symbol.asyncDispose]();
setSource(5);
assert(updates.join(',') === '3,4', 'Core did not release the Reactive subscription');
assert(host.status === 'stopped', 'The Host did not finish disposal');
assert(released === 1, 'Packed resource protocol failed to release exactly once');
assert(owner.signal.aborted, 'The retired Lifetime lost its cancellation signal');
const diagnostic = RecordedFailure.capture(new Error('diagnostic'));
assert(diagnostic.message === 'diagnostic', 'Diagnostic capture lost the error message');

let expire!: () => void;
let disarmed = 0;
const scheduled = createHost({
  shutdownDeadline(callback) {
    expire = callback;
    return {
      [Symbol.dispose]() {
        disarmed++;
      },
    };
  },
});
const changes = scheduled.change();
changes.install('scheduled', { plugin: definePlugin({ name: 'scheduled', setup() {} }) });
await scheduled.apply(await scheduled.plan(changes));
await scheduled.start();
await scheduled.stop();
expire();
assert(disarmed === 1 && scheduled.status === 'stopped', 'A retired deadline affected the Host');
