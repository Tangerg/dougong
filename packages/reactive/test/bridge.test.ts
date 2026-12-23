import { expect, it, vi } from 'vitest';
import { bridge, computed, type Readable } from '../src';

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
