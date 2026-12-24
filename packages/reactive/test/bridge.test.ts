import { describe, expect, it, vi } from 'vitest';
import { batch, bridge, computed, signal, type Readable } from '../src';

function externalSource<T>(initial: T) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set(next: T) {
      value = next;
      for (const listener of [...listeners]) listener();
    },
  };
}

it('lets computed values follow a source from another copy of the package', async () => {
  vi.resetModules();
  const copy = await import('../src/signals');
  const [source, setSource] = copy.signal(1);
  const [local, close] = bridge(source);
  const double = computed(() => local.get() * 2);
  const listener = vi.fn<() => void>();
  double.subscribe(listener);
  expect(double.get()).toBe(2);

  setSource(2);
  expect(double.get()).toBe(4);
  expect(listener).toHaveBeenCalledOnce();

  close();
  setSource(3);
  expect(double.get()).toBe(4);
  expect(listener).toHaveBeenCalledOnce();
});

it('subscribes before it reads, so no change can fall in between', () => {
  const trace: string[] = [];
  const source: Readable<number> = {
    get: () => {
      trace.push('get');
      return 1;
    },
    subscribe: () => {
      trace.push('subscribe');
      return () => trace.push('end');
    },
  };
  const [value, close] = bridge(source);
  value.get();
  value.get();
  close();
  expect(trace).toEqual(['subscribe', 'get', 'end']);
});

it.each(['first', 'last'])(
  'shows all listeners the same, even if one that runs %s changes the source',
  (position) => {
    const source = externalSource('initial');
    const [value] = bridge(source);
    const [event, publish] = signal(0);
    const seen: string[] = [];
    const read = () => seen.push(value.get());
    const write = () => source.set('later');
    for (const listener of position === 'first' ? [write, read] : [read, write])
      event.subscribe(listener);
    batch(() => {
      publish(1);
      source.set('announced');
    });
    expect(seen).toEqual(['announced']);
    expect(value.get()).toBe('later');
  },
);

describe('after it was closed', () => {
  it('keeps the value it had, even if nobody had read it', () => {
    const source = externalSource('last');
    const [value, close] = bridge(source);
    close();
    source.set('later');
    expect(value.get()).toBe('last');
  });

  it('keeps it in the middle of a batch', () => {
    const source = externalSource('last');
    const [value, close] = bridge(source);
    batch(() => {
      source.set('announced');
      close();
      source.set('later');
    });
    expect(value.get()).toBe('announced');
  });

  it('keeps it even if the source has not stopped calling', () => {
    const source = externalSource('last');
    source.subscribe(() => close());
    const [value, close] = bridge(source);
    source.set('later');
    expect(value.get()).toBe('last');
  });
});

it('treats an error of the source like a value', () => {
  const offline = () => {
    throw new Error('offline');
  };
  const source = externalSource<() => string>(offline);
  const [value, close] = bridge({ get: () => source.get()(), subscribe: source.subscribe });
  expect(() => value.get()).toThrow('offline');
  source.set(() => 'online');
  expect(value.get()).toBe('online');
  source.set(offline);
  close();
  source.set(() => 'online');
  expect(() => value.get()).toThrow('offline');
});
