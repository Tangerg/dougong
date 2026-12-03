import { setImmediate } from "node:timers/promises";
import { expect } from "vitest";

const collectionPasses = 8;

function requireCollector(): () => void {
  const collect = globalThis.gc;
  if (!collect) throw new TypeError("Retention tests require Node.js --expose-gc");
  return collect;
}

// A WeakRef keeps its target alive until the current job ends, so each pass yields to the event
// loop before collecting. Collection is nondeterministic: bounded passes give V8 the chance to clear
// unreachable targets, while a strongly reachable object survives every pass.
async function collectPass(collect: () => void) {
  await setImmediate();
  collect();
}

// For assertions that an object stays reachable: it gets every opportunity expectCollected grants.
export async function collectGarbage(): Promise<void> {
  const collect = requireCollector();
  for (let pass = 0; pass < collectionPasses; pass++) await collectPass(collect);
}

export async function expectCollected(
  references: Readonly<Record<string, WeakRef<object>>>,
): Promise<void> {
  const collect = requireCollector();
  const survivors = () =>
    Object.entries(references).flatMap(([name, reference]) => (reference.deref() ? [name] : []));
  for (let pass = 0; pass < collectionPasses && survivors().length; pass++)
    await collectPass(collect);
  expect(survivors(), "objects still reachable").toEqual([]);
}
