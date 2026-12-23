import { describe, expect, it, vi } from 'vitest';
import { expectCollected } from '../../../shared/test-support/garbage';
import { batch, computed, signal } from '../src/index';

describe('signal', () => {
  it('stores any value and notifies only changes', () => {
    const [count, setCount] = signal(0);
    const listener = vi.fn<() => void>();
    const stop = count.subscribe(listener);

    setCount(0);
    expect(listener).not.toHaveBeenCalled();
    setCount(1);
    expect(count.get()).toBe(1);
    expect(listener).toHaveBeenCalledOnce();

    stop();
    stop();
    setCount(2);
    expect(count.get()).toBe(2);
    expect(listener).toHaveBeenCalledOnce();

    const callback = () => 1;
    const [stored, store] = signal(callback);
    const next = () => 2;
    store(next);
    expect(stored.get()).toBe(next);
  });

  it('counts every subscription separately, even for the same listener', () => {
    const [count, setCount] = signal(0);
    const listener = vi.fn<() => void>();
    const stop = count.subscribe(listener);
    count.subscribe(listener);
    setCount(1);
    expect(listener).toHaveBeenCalledTimes(2);
    stop();
    setCount(2);
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it('skips a subscription that an earlier listener ended', () => {
    const [count, setCount] = signal(0);
    const second = vi.fn<() => void>();
    count.subscribe(() => stopSecond());
    const stopSecond = count.subscribe(second);
    setCount(1);
    expect(second).not.toHaveBeenCalled();
  });

  it('surfaces a failing listener without affecting the writer or other listeners', async () => {
    const [count, setCount] = signal(0);
    const failure = new Error('listener');
    const other = vi.fn<() => void>();
    count.subscribe(() => {
      throw failure;
    });
    count.subscribe(other);

    const surfaced = Promise.withResolvers<unknown>();
    const receivers = process.listeners('unhandledRejection');
    process.removeAllListeners('unhandledRejection');
    process.once('unhandledRejection', surfaced.resolve);
    try {
      setCount(1);
      expect(other).toHaveBeenCalledOnce();
      expect(await surfaced.promise).toBe(failure);
    } finally {
      for (const receiver of receivers) process.on('unhandledRejection', receiver);
    }
  });
});

describe('computed', () => {
  it('is calculated on demand and keeps its result until a source changes', () => {
    const [count, setCount] = signal(1);
    const [unrelated, setUnrelated] = signal(0);
    const calculate = vi.fn<() => { double: number }>(() => ({ double: count.get() * 2 }));
    const double = computed(calculate);
    expect(calculate).not.toHaveBeenCalled();

    const first = double.get();
    setUnrelated(unrelated.get() + 1);
    expect(double.get()).toBe(first);
    expect(calculate).toHaveBeenCalledOnce();

    setCount(2);
    setCount(3);
    expect(calculate).toHaveBeenCalledOnce();
    expect(double.get()).toEqual({ double: 6 });
    expect(calculate).toHaveBeenCalledTimes(2);
  });

  it('follows the sources of its last calculation', () => {
    const [useLeft, setUseLeft] = signal(true);
    const [left, setLeft] = signal('left');
    const [right, setRight] = signal('right');
    const calculate = vi.fn<() => string>(() => (useLeft.get() ? left.get() : right.get()));
    const selected = computed(calculate);
    const listener = vi.fn<() => void>();
    selected.subscribe(listener);

    setRight('ignored');
    expect(calculate).toHaveBeenCalledOnce();
    setUseLeft(false);
    expect(selected.get()).toBe('ignored');
    setLeft('ignored too');
    expect(calculate).toHaveBeenCalledTimes(2);
    setRight('selected');
    expect(selected.get()).toBe('selected');
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('never calculates a branch that an earlier change switched away from', () => {
    const [value, setValue] = signal<string | undefined>('text');
    const length = computed(() => value.get()!.length);
    const report = computed(() => (value.get() === undefined ? 'none' : `${length.get()}`));
    const observed = vi.fn<() => void>();
    report.subscribe(observed);
    setValue(undefined);
    expect(report.get()).toBe('none');
    expect(observed).toHaveBeenCalledOnce();
  });

  it('keeps the previous value when the given equality accepts the new one', () => {
    const [items, setItems] = signal([1, 2]);
    const even = computed(
      () => items.get().filter((item) => item % 2 === 0),
      (previous, next) => `${previous}` === `${next}`,
    );
    const downstream = vi.fn<() => number>(() => even.get().length);
    const size = computed(downstream);
    const listener = vi.fn<() => void>();
    size.subscribe(listener);
    const previous = even.get();
    setItems([2, 3]);
    expect(even.get()).toBe(previous);
    expect(downstream).toHaveBeenCalledOnce();
    expect(listener).not.toHaveBeenCalled();
    setItems([2, 4]);
    setItems([2, 4, 5]);
    expect(listener).toHaveBeenCalledOnce();
  });

  it('settles a diamond once and never shows a mixed state', () => {
    const [count, setCount] = signal(1);
    const double = computed(() => count.get() * 2);
    const triple = computed(() => count.get() * 3);
    const seen: string[] = [];
    const sum = computed(() => `${count.get()}: ${double.get()} + ${triple.get()}`);
    sum.subscribe(() => seen.push(sum.get()));
    setCount(2);
    batch(() => {
      setCount(3);
      setCount(4);
    });
    expect(seen).toEqual(['2: 4 + 6', '4: 8 + 12']);
  });

  it('keeps a failure as its result and announces failure and recovery', () => {
    const [count, setCount] = signal(1);
    const calculate = vi.fn<() => number>(() => {
      if (count.get() < 0) throw new RangeError('negative');
      return Math.sqrt(count.get());
    });
    const root = computed(calculate);
    const seen: unknown[] = [];
    const observe = () => {
      try {
        seen.push(root.get());
      } catch (error) {
        seen.push(error);
      }
    };
    root.subscribe(observe);
    setCount(-1);
    expect(() => root.get()).toThrow('negative');
    expect(calculate).toHaveBeenCalledTimes(2);
    setCount(4);
    expect(seen).toEqual([new RangeError('negative'), 2]);

    // Subscribing to a failed value waits for its recovery.
    setCount(-1);
    const recovered = vi.fn<() => void>();
    const failing = computed(() => root.get() + 1);
    failing.subscribe(recovered);
    setCount(9);
    expect(recovered).toHaveBeenCalledOnce();
    expect(failing.get()).toBe(4);
  });

  it('recovers even if the first result after a failure is undefined', () => {
    const [failing, setFailing] = signal(true);
    const value = computed(() => {
      if (failing.get()) throw new Error('not yet');
    });
    expect(() => value.get()).toThrow('not yet');
    setFailing(false);
    expect(value.get()).toBeUndefined();
  });

  it('visits a value once, however many paths lead to it', () => {
    const [count, setCount] = signal(1);
    let [left, right] = [count, count];
    for (let level = 0; level < 60; level++) {
      const [a, b] = [left, right];
      left = computed(() => (a.get() + b.get()) % 1000);
      right = computed(() => (a.get() + b.get() + 1) % 1000);
    }
    const before = left.get();
    const listener = vi.fn<() => void>();
    left.subscribe(listener);
    setCount(2);
    expect(left.get()).not.toBe(before);
    expect(listener).toHaveBeenCalledOnce();
  });

  it('rejects a value that depends on itself and recovers when the cycle is gone', () => {
    const [cyclic, setCyclic] = signal(true);
    const left = computed((): number => (cyclic.get() ? right.get() : 1));
    const right = computed((): number => left.get() + 1);
    expect(() => right.get()).toThrow('cannot depend on itself');
    const listener = vi.fn<() => void>();
    right.subscribe(listener);
    setCyclic(false);
    expect(right.get()).toBe(2);
    expect(left.get()).toBe(1);
    expect(listener).toHaveBeenCalledOnce();
    // The value from before does not hide a new cycle.
    setCyclic(true);
    expect(() => right.get()).toThrow('cannot depend on itself');
  });

  it('cannot write a signal', () => {
    const [count, setCount] = signal(0);
    const invalid = computed(() => {
      setCount(1);
      return count.get();
    });
    expect(() => invalid.get()).toThrow('cannot write a signal');
    expect(count.get()).toBe(0);
  });

  it('is retained by its sources only while it is observed', async () => {
    const [source, setSource] = signal(1);
    const [former] = signal(1);
    const references = (() => {
      const read = computed(() => source.get());
      const inner = computed(() => source.get());
      const observed = computed(() => inner.get());
      const switching = computed(() => (source.get() === 1 ? former.get() : 0));
      read.get();
      const stops = [observed, switching].map((value) => value.subscribe(() => {}));
      setSource(2);
      for (const stop of stops) stop();
      return {
        read: new WeakRef(read),
        inner: new WeakRef(inner),
        observed: new WeakRef(observed),
        switching: new WeakRef(switching),
      };
    })();
    await expectCollected(references);
    expect([source.get(), former.get()]).toEqual([2, 1]);
  });
});

describe('batch', () => {
  it('applies writes at once and notifies when the outermost batch ends', () => {
    const [count, setCount] = signal(0);
    const double = computed(() => count.get() * 2);
    const seen: number[] = [];
    double.subscribe(() => seen.push(double.get()));
    const result = batch(() => {
      setCount(1);
      expect(double.get()).toBe(2);
      batch(() => setCount(2));
      expect(seen).toEqual([]);
      return 'done';
    });
    expect(result).toBe('done');
    expect(seen).toEqual([4]);
  });

  it('notifies what was written before the operation failed', () => {
    const [count, setCount] = signal(0);
    const listener = vi.fn<() => void>();
    count.subscribe(listener);
    expect(() =>
      batch(() => {
        setCount(1);
        throw new Error('operation');
      }),
    ).toThrow('operation');
    expect(listener).toHaveBeenCalledOnce();
  });
});

describe('a listener that writes', () => {
  it.each(['first', 'last'])('shows the others every state, even if it runs %s', (position) => {
    const [count, setCount] = signal(0);
    const double = computed(() => count.get() * 2);
    const seen: Array<readonly number[]> = [];
    const read = () => void seen.push([count.get(), double.get()]);
    const write = () => {
      if (count.get() === 1) batch(() => setCount(2));
      read();
    };
    for (const listener of position === 'first' ? [write, read] : [read, write])
      double.subscribe(listener);
    batch(() => {
      setCount(1);
      expect(count.get()).toBe(1);
    });
    expect(seen).toEqual([
      [1, 2],
      [1, 2],
      [2, 4],
      [2, 4],
    ]);
  });

  it('can build on what was written last, which a computed value does not show yet', () => {
    const [event, publish] = signal('');
    const [log, setLog, latestLog] = signal<readonly string[]>([]);
    const size = computed(() => latestLog().length);
    const seen: Array<readonly number[]> = [];
    const read = () => void seen.push([log.get().length, size.get()]);
    for (const name of ['first', 'second'])
      event.subscribe(() => {
        setLog([...latestLog(), `${name} ${event.get()}`]);
        setLog([...latestLog(), name]);
        read();
      });
    log.subscribe(read);
    publish('open');
    expect(log.get()).toEqual(['first open', 'first', 'second open', 'second']);
    expect(seen).toEqual([
      [0, 0],
      [0, 0],
      [4, 4],
    ]);
  });
});

// Compares random graphs against plain recursive evaluation. Every calculation picks its sources by
// value. Listeners write as well, and whoever a state concerns has to see it before the next one.
it('agrees with direct evaluation for random graphs, writes and subscriptions', () => {
  let seed = 20261223;
  const random = (limit: number) => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return Math.floor((seed / 2 ** 32) * limit);
  };
  let rounds = 0;
  for (let graph = 0; graph < 60; graph++) {
    const signals = Array.from({ length: 4 }, () => signal(random(4)));
    const shapes = Array.from({ length: 12 }, (_, index) => {
      const pick = () => random(signals.length + index);
      return { condition: pick(), whenOdd: pick(), whenEven: pick(), modulus: 2 + random(4) };
    });
    const nodes = signals.map(([value]) => value);
    // A calculation can also ask for the latest write and gets the same.
    const reads = signals.map(([value, , latest], index) => (index % 2 ? latest : value.get));
    for (const shape of shapes) {
      const node = computed(() => {
        const condition = reads[shape.condition]!();
        const chosen = reads[condition % 2 ? shape.whenOdd : shape.whenEven]!();
        return (condition + chosen) % shape.modulus;
      });
      nodes.push(node);
      reads.push(node.get);
    }
    const expected = (index: number, state: readonly number[]): number => {
      if (index < state.length) return state[index]!;
      const shape = shapes[index - state.length]!;
      const condition = expected(shape.condition, state);
      const chosen = expected(condition % 2 ? shape.whenOdd : shape.whenEven, state);
      return (condition + chosen) % shape.modulus;
    };
    const current = () => signals.map(([value]) => value.get());
    const read = (index: number) => expect(nodes[index]!.get()).toBe(expected(index, current()));
    const write = () => signals[random(signals.length)]![1](random(4));

    const subscriptions = new Map<number, () => void>();
    // The state that listeners are told about, and those who still have to see it.
    let state = current();
    const missing = new Set<number>();
    const told = new Set<number>();
    let feedback = 0;
    const enter = () => {
      const next = current();
      if (`${next}` === `${state}`) return;
      expect([...missing]).toEqual([]);
      for (const index of subscriptions.keys())
        if (expected(index, next) !== expected(index, state)) missing.add(index);
      told.clear();
      state = next;
      rounds++;
    };
    const listen = (index: number) => {
      enter();
      expect([...told]).not.toContain(index);
      told.add(index);
      missing.delete(index);
      if (!feedback) return;
      feedback--;
      write();
      expect(current()).toEqual(state);
      read(random(nodes.length));
    };

    for (let step = 0; step < 60; step++) {
      const index = random(nodes.length);
      if (random(4) === 0) {
        subscriptions.get(index)?.();
        if (!subscriptions.delete(index))
          subscriptions.set(
            index,
            nodes[index]!.subscribe(() => listen(index)),
          );
        continue;
      }
      feedback = random(3);
      batch(() => {
        write();
        if (random(2)) read(index);
        if (random(2)) write();
      });
      enter();
      expect([...missing]).toEqual([]);
      told.clear();
      if (random(2)) read(index);
    }
  }
  // Feedback has to occur, otherwise the comparison proves little.
  expect(rounds).toBeGreaterThan(60 * 45);
});
