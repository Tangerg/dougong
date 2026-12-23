import { expect, it, vi } from 'vitest';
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
      for (const listener of listeners) listener();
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

it('keeps the value it had when it was closed, even if nobody had read it', () => {
  const source = externalSource('last');
  const [value, close] = bridge(source);
  close();
  source.set('later');
  expect(value.get()).toBe('last');
});
