import { setImmediate } from 'node:timers/promises';
import { expect, it, vi } from 'vitest';
import { expectCollected } from '../../../shared/test-support/garbage';
import { ControlledReadable } from '../../../shared/test-support/controlled-readable';
import { bridge, batch, computed, signal, type Readable } from '../src';

// A source outside the local dependency graph. The test decides when it notifies.
function foreign<T>(get: () => T, release: () => void = () => {}) {
  let listener!: () => void;
  const source: Readable<T> = {
    get,
    subscribe(subscriber) {
      listener = subscriber;
      return { [Symbol.dispose]: release };
    },
  };
  return { source, notify: () => listener() };
}

// Every read of the armed source changes it to the replacement and notifies before returning.
function superseded(replacement: number) {
  let value = 0;
  let armed = false;
  const { source, notify } = foreign(() => {
    const current = value;
    if (armed) {
      armed = false;
      value = replacement;
      notify();
    }
    return current;
  });
  return {
    source,
    change() {
      value = 1;
      armed = true;
      notify();
    },
  };
}

it('tracks a signal created by an independently loaded copy of the package', async () => {
  vi.resetModules();
  const copy = await import('../src/signals');
  const [source, setSource] = copy.signal(1);
  const local = bridge(source);
  const derived = computed(() => local.get() * 2);
  expect(derived.get()).toBe(2);
  setSource(2);
  expect(derived.get()).toBe(4);
  local[Symbol.dispose]();
  expect(() => local.get()).toThrow('disposed');
  expect(() => derived.get()).toThrow('disposed');
  expect(() => local.subscribe(() => {})).toThrow('disposed');
});

it("captures the subscription's disposal method and releases it once", () => {
  const disposed = vi.fn<() => void>();
  // A subscription can also be a Promise. Only its disposal protocol counts.
  const subscription = Object.assign(Promise.resolve(), {
    [Symbol.dispose]() {
      expect(this).toBe(subscription);
      disposed();
    },
  });
  const local = bridge({ get: () => 1, subscribe: () => subscription });
  expect('set' in local).toBe(false);
  subscription[Symbol.dispose] = () => {};
  local[Symbol.dispose]();
  local[Symbol.dispose]();
  expect(disposed).toHaveBeenCalledOnce();
});

it('rejects an invalid source and releases a subscription that arrives later', async () => {
  expect(() => bridge(undefined as never)).toThrow('bridge() expects a readable source');
  expect(() => bridge({ get: () => 0 } as never)).toThrow('bridge() expects a readable source');
  const get = vi.fn<() => number>();
  const released = vi.fn<() => void>();
  for (const late of [
    Promise.reject(new Error('late failure')),
    Promise.resolve({ [Symbol.dispose]: released }),
  ])
    expect(() => bridge({ get, subscribe: () => late as never })).toThrow(
      'Readable.subscribe() must return a Disposable',
    );
  await setImmediate();
  expect(released).toHaveBeenCalledOnce();
  expect(get).not.toHaveBeenCalled();
});

it('rejects a subscription whose synchronous disposer returns a Promise', () => {
  const local = bridge(
    foreign(
      () => 1,
      () => Promise.reject(new Error('late release')),
    ).source,
  );
  expect(() => local[Symbol.dispose]()).toThrow('Symbol.dispose must be synchronous');
});

it('reads once after it subscribed, including inside a batch', () => {
  let subscribed = false;
  const get = vi.fn<() => number>(() => {
    expect(subscribed).toBe(true);
    return 42;
  });
  const changed = vi.fn<() => void>();
  const local = batch(() => {
    const local = bridge({
      get,
      subscribe(listener) {
        subscribed = true;
        listener();
        return { [Symbol.dispose]() {} };
      },
    });
    local.subscribe(changed);
    expect(local.get()).toBe(42);
    return local;
  });
  expect(local.get()).toBe(42);
  expect(get).toHaveBeenCalledOnce();
  expect(changed).not.toHaveBeenCalled();
});

it.each([1, 2])('releases the subscription when the first read fails (%i failures)', (count) => {
  const failures = [new Error('read failed'), new Error('release failed')].slice(0, count);
  const [readFailure, releaseFailure] = failures;
  const release = vi.fn<() => void>(() => {
    if (releaseFailure) throw releaseFailure;
  });
  const { source } = foreign(() => {
    throw readFailure;
  }, release);
  let thrown: unknown;
  try {
    bridge(source);
  } catch (error) {
    thrown = error;
  }
  expect(thrown instanceof AggregateError ? thrown.errors : [thrown]).toEqual(failures);
  expect(release).toHaveBeenCalledOnce();
});

it('forgets the source even if releasing the subscription fails', async () => {
  const failure = new Error('cannot unsubscribe');
  function closed() {
    const source = new ControlledReadable('value');
    const local = bridge({
      get: () => source.get(),
      subscribe(listener) {
        const subscription = source.subscribe(listener);
        return {
          [Symbol.dispose]() {
            subscription[Symbol.dispose]();
            throw failure;
          },
        };
      },
    });
    expect(() => local[Symbol.dispose]()).toThrow(failure);
    expect(source.subscriptionsDisposed).toBe(1);
    return { local, source: new WeakRef(source) };
  }
  const { local, source } = closed();
  await expectCollected({ source });
  expect(() => local.get()).toThrow('disposed');
});

it('detaches computed dependants while the application retains a disposed bridge', async () => {
  const local = bridge(signal(1)[0]);
  function attach() {
    const observer = () => {};
    computed(() => local.get()).subscribe(observer);
    return new WeakRef(observer);
  }
  const observer = attach();
  local[Symbol.dispose]();
  await expectCollected({ observer });
  expect(() => local.get()).toThrow('disposed');
});

it('reports the failures of both the last subscribers and the release', () => {
  const failures = [new Error('subscriber'), new Error('release')];
  const { source } = foreign(
    () => 1,
    () => {
      throw failures[1];
    },
  );
  const local = bridge(source);
  local.subscribe(() => {
    throw failures[0];
  });
  expect(() => local[Symbol.dispose]()).toThrow(expect.objectContaining({ errors: failures }));
});

it('ignores equal values and notifications that arrive after disposal', () => {
  const get = vi.fn<() => number>(() => 1);
  const { source, notify } = foreign(get);
  const local = bridge(source);
  const changed = vi.fn<() => void>();
  local.subscribe(changed);
  notify();
  expect(changed).not.toHaveBeenCalled();
  local[Symbol.dispose]();
  const reads = get.mock.calls.length;
  notify();
  expect(get).toHaveBeenCalledTimes(reads);
  expect(changed).toHaveBeenCalledOnce();
});

it('settles source changes made while reading without nesting the reads', () => {
  let value = 1;
  let depth = 0;
  const { source, notify } = foreign(() => {
    expect(++depth).toBe(1);
    const current = value;
    if (value % 5000) {
      value++;
      notify();
    }
    depth--;
    return current;
  });
  const local = bridge(source);
  expect(local.get()).toBe(5000);
  value++;
  notify();
  expect(local.get()).toBe(10_000);
});

it.each([0, 2])('does not publish a superseded read before the settled value %s', (settled) => {
  const { source, change } = superseded(settled);
  const local = bridge(source);
  const observed: number[] = [];
  local.subscribe(() => observed.push(local.get()));
  change();
  expect(local.get()).toBe(settled);
  expect(observed).toEqual(settled === 0 ? [] : [2]);
});

it('does not replace a newer value with the failure of a superseded read', () => {
  let value = 0;
  let armed = false;
  const { source, notify } = foreign(() => {
    if (armed) {
      armed = false;
      value = 2;
      notify();
      throw new Error('superseded');
    }
    return value;
  });
  const local = bridge(source);
  const failure = new Error('subscriber');
  local.subscribe(() => {
    expect(local.get()).toBe(2);
    throw failure;
  });
  armed = true;
  expect(notify).toThrow(failure);
  expect(local.get()).toBe(2);
});

it.each([false, true])(
  'delivers every subscriber failure after a superseded read (inside a batch: %s)',
  (batched) => {
    const { source, change } = superseded(2);
    const local = bridge(source);
    const failures = [new Error('first subscriber'), new Error('second subscriber')];
    const observed: number[] = [];
    for (const failure of failures)
      local.subscribe(() => {
        observed.push(local.get());
        throw failure;
      });
    const publish = () => {
      if (!batched) return change();
      batch(() => {
        change();
        expect(observed).toEqual([]);
      });
    };
    expect(publish).toThrow(expect.objectContaining({ errors: failures }));
    expect(observed).toEqual([2, 2]);
  },
);

it('rejects an asynchronous subscriber after a superseded read', async () => {
  const { source, change } = superseded(2);
  const local = bridge(source);
  local.subscribe((() => Promise.reject(new Error('late subscriber'))) as () => void);
  expect(change).toThrow('Signal subscribers must be synchronous');
  expect(local.get()).toBe(2);
  await setImmediate();
});

it('projects a failed read and announces the recovery of an unchanged value', () => {
  const [revision, setRevision] = signal(0);
  const failure = new Error('unavailable');
  const local = bridge(
    computed(() => {
      if (revision.get() === 1) throw failure;
      return 'ready';
    }),
  );
  const rendered = computed(() => {
    try {
      return local.get();
    } catch (error) {
      return error;
    }
  });
  const seen: unknown[] = [];
  using _subscription = rendered.subscribe(() => {
    seen.push(rendered.get());
  });
  setRevision(1);
  expect(() => local.get()).toThrow(failure);
  setRevision(2);
  expect(seen).toEqual([failure, 'ready']);
});

it('ends once when the source disposes the bridge inside its own read', () => {
  const release = vi.fn<() => void>();
  let closing = false;
  const { source, notify } = foreign(() => {
    if (closing) local[Symbol.dispose]();
    return 5;
  }, release);
  const local = bridge(source);
  const failure = new Error('terminal subscriber');
  const subscriber = vi.fn<() => never>(() => {
    expect(() => local.get()).toThrow('disposed');
    throw failure;
  });
  local.subscribe(subscriber);
  closing = true;
  expect(notify).toThrow(failure);
  notify();
  local[Symbol.dispose]();
  expect(() => local.get()).toThrow('disposed');
  expect(release).toHaveBeenCalledOnce();
  expect(subscriber).toHaveBeenCalledOnce();
});

it.each(['batch', 'subscriber'] as const)(
  'notifies the remaining subscribers once when it is disposed during a %s',
  (boundary) => {
    const local = bridge(signal(1)[0]);
    const notified = vi.fn<() => void>(() => expect(() => local.get()).toThrow('disposed'));
    const withdrawn = vi.fn<() => void>();
    local.subscribe(notified);
    const subscription = local.subscribe(withdrawn);
    const stop = () => {
      local[Symbol.dispose]();
      subscription[Symbol.dispose]();
    };
    if (boundary === 'batch') batch(stop);
    else {
      const [trigger, setTrigger] = signal(false);
      using _subscription = trigger.subscribe(stop);
      setTrigger(true);
    }
    expect(notified).toHaveBeenCalledOnce();
    expect(withdrawn).not.toHaveBeenCalled();
  },
);

it('coalesces changes in a batch and revokes a pending value immediately', () => {
  let value = 0;
  const { source, notify } = foreign(() => value);
  const local = bridge(source);
  const observed = computed(() => local.get());
  const changed = vi.fn<() => void>();
  using _subscription = local.subscribe(changed);
  expect(observed.get()).toBe(0);
  batch(() => {
    value = 1;
    notify();
    expect(local.get()).toBe(0);
    value = 0;
    notify();
  });
  expect(changed).not.toHaveBeenCalled();
  batch(() => {
    value = 2;
    notify();
    local[Symbol.dispose]();
    expect(() => local.get()).toThrow('disposed');
    expect(() => observed.get()).toThrow('disposed');
  });
  expect(changed).toHaveBeenCalledOnce();
});

it('has no effects inside a calculation', () => {
  const get = vi.fn<() => number>(() => 7);
  const release = vi.fn<() => void>();
  const { source, notify } = foreign(get, release);
  const subscribe = vi.spyOn(source, 'subscribe');
  expect(() => computed(() => bridge(source)).get()).toThrow('cannot create a bridge');
  expect(subscribe).not.toHaveBeenCalled();
  const local = bridge(source);
  expect(() => computed(() => local.subscribe(() => {})).get()).toThrow('cannot subscribe');
  expect(() => computed(() => notify()).get()).toThrow('cannot refresh a bridge');
  expect(() => computed(() => local[Symbol.dispose]()).get()).toThrow('cannot dispose a bridge');
  expect(get).toHaveBeenCalledOnce();
  expect(release).not.toHaveBeenCalled();
  expect(local.get()).toBe(7);
  local[Symbol.dispose]();
  expect(release).toHaveBeenCalledOnce();
});
