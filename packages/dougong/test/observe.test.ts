import { setImmediate } from 'node:timers/promises';
import { expect, it, vi } from 'vitest';
import { extensionPoint, service } from 'dougong/contracts';
import { ControlledReadable } from '../../../shared/test-support/controlled-readable';
import { errorTree } from '../../../shared/test-support/error-tree';
import { expectCollected } from '../../../shared/test-support/garbage';
import { installPlugin } from '../../../shared/test-support/plugins';
import {
  createHost,
  observe,
  type ChildLifetime,
  type LifetimeContext,
  type Observer,
  type Readable,
} from '../src/index';

// One plugin observes the source in its setup.
async function observing<T, Result>(source: Readable<T>, observer: Observer<T, Result>) {
  const report = vi.fn<(error: unknown) => void>();
  const host = createHost({ onError: report });
  const attached: { lifetime?: LifetimeContext; observation?: AsyncDisposable } = {};
  await installPlugin(host, {
    name: 'observer',
    setup({ lifetime }) {
      attached.lifetime = lifetime;
      attached.observation = observe(lifetime, source, observer);
    },
  });
  return { host, report, attached };
}

it('replaces the resources of one value only with those of the latest', async () => {
  const source = new ControlledReadable('A');
  const get = vi.spyOn(source, 'get');
  const releasing = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const trace: string[] = [];
  const { host } = await observing(source, (value, child) => {
    trace.push(`open ${value}`);
    child.defer(async () => {
      releasing.resolve();
      await resume.promise;
      trace.push(`close ${value}`);
    });
  });
  await host.start();
  source.value = 'B';
  source.notify();
  await releasing.promise;
  source.value = 'C';
  source.notify();
  resume.resolve();
  await setImmediate();
  expect(trace).toEqual(['open A', 'close A', 'open C']);
  // The replacement already saw the change that arrived during the release.
  expect(get).toHaveBeenCalledTimes(3);
  await host.stop();
  expect(trace).toEqual(['open A', 'close A', 'open C', 'close C']);
  expect(source.subscriptionsDisposed).toBe(1);
});

it('keeps the live resources when a change settles on the same value', async () => {
  const source = new ControlledReadable(0);
  const seen: number[] = [];
  const release = vi.fn<() => void>();
  const { host } = await observing(
    {
      get() {
        const { value } = source;
        if (value === 1) {
          source.value = 0;
          source.notify();
        }
        return value;
      },
      subscribe: source.subscribe.bind(source),
    },
    (value, child) => {
      seen.push(value);
      child.defer(release);
    },
  );
  await host.start();
  for (const value of [0, 1]) {
    source.value = value;
    source.notify();
    await setImmediate();
  }
  expect(seen).toEqual([0]);
  expect(release).not.toHaveBeenCalled();
  source.value = 2;
  source.notify();
  await setImmediate();
  expect(seen).toEqual([0, 2]);
  await host.stop();
});

it.each(['value', 'error'] as const)(
  'starts with the settled value when its first %s is superseded inside get',
  async (outcome) => {
    const source = new ControlledReadable(0);
    const seen: number[] = [];
    const { host } = await observing(
      {
        get() {
          const { value } = source;
          if (value < 3) {
            source.value++;
            source.notify();
            if (outcome === 'error') throw new Error('superseded');
          }
          return value;
        },
        subscribe: source.subscribe.bind(source),
      },
      (value) => seen.push(value),
    );
    await host.start();
    await setImmediate();
    expect(seen).toEqual([3]);
    await host.stop();
  },
);

it('reads the first value after it owns the subscription and the child', async () => {
  const source = new ControlledReadable(0);
  const seen: number[] = [];
  const { host, attached } = await observing(new ControlledReadable('idle'), () => {});
  await host.start();
  using _changes = host.instances.subscribe(() => {
    const observation = host.instances.get()[0]!.lifetime.children[1];
    if (source.value || !observation?.children.length) return;
    source.value = 1;
    source.notify();
  });
  observe(attached.lifetime!, source, (value) => seen.push(value));
  await setImmediate();
  expect(seen).toEqual([1]);
  await host.stop();
});

it('follows a change that the observer makes itself', async () => {
  const source = new ControlledReadable(0);
  const seen: number[] = [];
  const { host } = await observing(source, (value) => {
    seen.push(value);
    if (value === 2) return;
    source.value++;
    source.notify();
  });
  await host.start();
  await setImmediate();
  expect(seen).toEqual([0, 1, 2]);
  await host.stop();
});

it('follows the contributions of other plugins', async () => {
  const ITEMS = extensionPoint<string>('observe/items');
  const seen: string[][] = [];
  await using host = createHost();
  await installPlugin(host, {
    name: 'reader',
    requires: { items: ITEMS },
    setup({ lifetime, dependencies }) {
      observe(lifetime, dependencies.items, (entries) => {
        seen.push(entries.map(({ installation, key }) => `${installation}/${key}`));
      });
    },
  });
  await host.start();
  await installPlugin(host, {
    name: 'writer',
    setup({ contributions }) {
      contributions.add(ITEMS, 'first', '1');
      contributions.add(ITEMS, 'second', '2');
    },
  });
  await setImmediate();
  expect(seen).toEqual([[], ['writer/first', 'writer/second']]);
});

it.each(['native', 'structural'] as const)(
  'rejects an observer with a %s asynchronous result',
  async (kind) => {
    const source = new ControlledReadable(1);
    const pending = Promise.reject(new Error('late observer failure'));
    // oxlint-disable-next-line unicorn/no-thenable -- Observers must reject structural results too.
    const result = kind === 'native' ? pending : { then: pending.then.bind(pending) };
    const { host } = await observing(source, (() => result) as () => void);
    const failure = await host.start().catch((error: unknown) => error);
    expect(errorTree(failure)).toContainEqual(
      new TypeError('Observers must be synchronous; use lifetime.spawn() for async work'),
    );
    expect(source.subscriptionsDisposed).toBe(1);
  },
);

it('validates every argument before it opens a child', async () => {
  const source = new ControlledReadable(1);
  const { host, attached } = await observing(source, () => {});
  await host.start();
  const before = host.instances.get();
  const lifetime = attached.lifetime!;
  expect(() => observe({ ...lifetime }, source, () => {})).toThrow('Expected a Dougong Lifetime');
  expect(() => observe(lifetime, {} as never, () => {})).toThrow('observe() expects a readable');
  expect(() => observe(lifetime, source, undefined as never)).toThrow(
    'Observer must be a function',
  );
  expect(host.instances.get()).toBe(before);
  await host.stop();
});

it.each(['subscribe', 'read', 'observer'] as const)(
  'leaves nothing behind when the first %s fails',
  async (stage) => {
    const failure = new Error(`${stage} failed`);
    const source = new ControlledReadable(1);
    const { host, attached } = await observing(new ControlledReadable('idle'), () => {});
    await host.start();
    const before = host.instances.get();
    if (stage === 'subscribe') source.subscribeError = failure;
    if (stage === 'read') source.getError = failure;
    const released = vi.fn<() => void>();
    const observer = vi.fn<Observer<number>>((_value, child) => {
      child.defer(released);
      throw failure;
    });
    expect(() => observe(attached.lifetime!, source, observer)).toThrow(failure);
    await setImmediate();
    expect(host.instances.get()).toEqual(before);
    expect(source.subscriptionsDisposed).toBe(stage === 'subscribe' ? 0 : 1);
    expect(observer).toHaveBeenCalledTimes(stage === 'observer' ? 1 : 0);
    expect(released).toHaveBeenCalledTimes(stage === 'observer' ? 1 : 0);
    await host.stop();
  },
);

it.each(['read', 'observer'] as const)(
  'ends the observation and reports a later %s failure once',
  async (stage) => {
    const failure = new Error(`${stage} failed`);
    const source = new ControlledReadable(1);
    const trace: string[] = [];
    const { host, report } = await observing(source, (value, child) => {
      trace.push(`open ${value}`);
      child.defer(() => trace.push(`close ${value}`));
      if (value === 2) throw failure;
    });
    await host.start();
    source.value = 2;
    if (stage === 'read') source.getError = failure;
    source.notify();
    await setImmediate();
    source.value = 3;
    source.notify();
    await setImmediate();
    expect(trace).toEqual(
      stage === 'read' ? ['open 1', 'close 1'] : ['open 1', 'close 1', 'open 2', 'close 2'],
    );
    expect(source.subscriptionsDisposed).toBe(1);
    expect(report).toHaveBeenCalledExactlyOnceWith(failure);
    expect(host.status).toBe('running');
    await host.stop();
  },
);

it('quarantines the Host instead of replacing a value it could not release', async () => {
  const failure = new Error('release failed');
  const source = new ControlledReadable(1);
  const seen: number[] = [];
  const { host, report } = await observing(source, (value, child) => {
    seen.push(value);
    child.defer(() => {
      throw failure;
    });
  });
  await host.start();
  source.value = 2;
  source.notify();
  await setImmediate();
  expect(seen).toEqual([1]);
  expect(host.status).toBe('quarantined');
  expect(report).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ code: 'HOST_QUARANTINED' }),
  );
  expect(errorTree(report.mock.calls[0]![0])).toContain(failure);
});

it.each(['observation', 'Host'] as const)(
  'joins the release in progress when the %s closes during a replacement',
  async (closer) => {
    const source = new ControlledReadable(1);
    const get = vi.spyOn(source, 'get');
    const releasing = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const seen: number[] = [];
    const released = vi.fn<() => void>();
    const { host, report, attached } = await observing(source, (value, child) => {
      seen.push(value);
      child.defer(async () => {
        releasing.resolve();
        await resume.promise;
        released();
      });
    });
    await host.start();
    source.value = 2;
    source.notify();
    await releasing.promise;
    const observation = attached.observation!;
    const closing = closer === 'Host' ? host.stop() : observation[Symbol.asyncDispose]();
    await setImmediate();
    expect(released).not.toHaveBeenCalled();
    const reads = get.mock.calls.length;
    source.value = 3;
    source.notify();
    resume.resolve();
    await closing;
    expect(get).toHaveBeenCalledTimes(reads);
    expect(released).toHaveBeenCalledOnce();
    expect(source.subscriptionsDisposed).toBe(1);
    expect(observation[Symbol.asyncDispose]()).toBe(observation[Symbol.asyncDispose]());
    expect(seen).toEqual([1]);
    expect(report).not.toHaveBeenCalled();
    await host.stop();
  },
);

it('waits for a child that the observer closed itself', async () => {
  const source = new ControlledReadable(1);
  const resume = Promise.withResolvers<void>();
  const trace: string[] = [];
  const { host } = await observing(source, (value, child) => {
    trace.push(`open ${value}`);
    child.defer(async () => {
      await resume.promise;
      trace.push(`close ${value}`);
    });
    if (value === 1) void child[Symbol.asyncDispose]();
  });
  await host.start();
  source.value = 2;
  source.notify();
  await setImmediate();
  expect(trace).toEqual(['open 1']);
  resume.resolve();
  await setImmediate();
  expect(trace).toEqual(['open 1', 'close 1', 'open 2']);
  await host.stop();
});

it('keeps the current resources until the consumers of its owner have left', async () => {
  const CONNECTION = service<{ readonly send: (message: string) => void }>('observe/connection');
  const source = new ControlledReadable('a');
  const leaving = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const trace: string[] = [];
  const report = vi.fn<(error: unknown) => void>();
  const host = createHost({ onError: report });
  await installPlugin(host, {
    name: 'provider',
    provides: { connection: CONNECTION },
    setup({ lifetime }) {
      observe(lifetime, source, (value, child) => {
        trace.push(`open ${value}`);
        child.defer(() => trace.push(`close ${value}`));
      });
      return { connection: { send: (message) => trace.push(message) } };
    },
  });
  await installPlugin(host, {
    name: 'consumer',
    requires: { connection: CONNECTION },
    setup({ lifetime, dependencies }) {
      lifetime.defer(async () => {
        leaving.resolve();
        await resume.promise;
        dependencies.connection.send('flush');
      });
    },
  });
  await host.start();
  const stopping = host.stop();
  await leaving.promise;
  source.value = 'b';
  source.notify();
  await setImmediate();
  resume.resolve();
  await stopping;
  expect(trace).toEqual(['open a', 'flush', 'close a']);
  expect(report).not.toHaveBeenCalled();
});

it('releases a subscription that arrives after its owner has closed', async () => {
  const { host, attached } = await observing(new ControlledReadable('idle'), () => {});
  await host.start();
  const owner: ChildLifetime = attached.lifetime!.child('closing');
  const unsubscribe = vi.fn<() => void>();
  const observer = vi.fn<() => void>();
  let closing!: Promise<void>;
  const source: Readable<number> = {
    get: () => 1,
    subscribe() {
      closing = owner[Symbol.asyncDispose]();
      return { [Symbol.dispose]: unsubscribe };
    },
  };
  expect(() => observe(owner, source, observer)).toThrow('Lifetime is closed to new work');
  await closing;
  expect(unsubscribe).toHaveBeenCalledOnce();
  expect(observer).not.toHaveBeenCalled();
  await host.stop();
});

it('keeps neither the source nor the observer once it has ended', async () => {
  const { host, attached } = await observing(new ControlledReadable('idle'), () => {});
  await host.start();
  async function finished() {
    const value = {};
    const source = new ControlledReadable(value);
    const observer = () => {};
    const observation = observe(attached.lifetime!, source, observer);
    await observation[Symbol.asyncDispose]();
    const references = {
      value: new WeakRef(value),
      source: new WeakRef(source),
      observer: new WeakRef(observer),
    };
    return { observation, references };
  }
  const { observation, references } = await finished();
  await expectCollected(references);
  await observation[Symbol.asyncDispose]();
  await host.stop();
});
