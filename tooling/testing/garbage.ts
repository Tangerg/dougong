import { expect } from "vitest";

const collectionPasses = 8;

// Collection is nondeterministic: bounded passes across event-loop turns let V8 clear weak
// references, while an object that is still strongly reachable survives every pass.
export async function expectCollected(
  references: Readonly<Record<string, WeakRef<object>>>,
): Promise<void> {
  const collect = globalThis.gc;
  if (!collect) throw new TypeError("Retention tests require Node.js --expose-gc");
  const survivors = () =>
    Object.entries(references).flatMap(([name, reference]) => (reference.deref() ? [name] : []));
  for (let pass = 0; pass < collectionPasses && survivors().length; pass++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    collect();
  }
  expect(survivors(), "objects still reachable").toEqual([]);
}
