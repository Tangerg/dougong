import { setImmediate } from 'node:timers/promises';
import { expect } from 'vitest';

const passes = 8;

export async function expectCollected(
  references: Readonly<Record<string, WeakRef<object>>>,
): Promise<void> {
  const collect = globalThis.gc;
  if (!collect) throw new TypeError('Retention tests require Node.js --expose-gc');
  const survivors = () =>
    Object.entries(references).flatMap(([name, reference]) => (reference.deref() ? [name] : []));
  for (let pass = 0; pass < passes && survivors().length; pass++) {
    // A WeakRef that was read keeps its target alive until the current job has ended.
    await setImmediate();
    collect();
  }
  expect(survivors(), 'objects still reachable').toEqual([]);
}
