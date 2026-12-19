import { synchronousValues } from "dougong/advanced";
import type { AnyPlugin, CancellationSignal } from "dougong";

/** Returns a Plugin declaration, synchronously or asynchronously. Platform validates the result. */
export type Loader<Reference> = (
  this: void,
  reference: Reference,
  signal: CancellationSignal,
) => unknown;

// Same-realm imports provide no isolation; authorization cannot constrain admitted code.
export async function importPlugin(
  reference: string,
  signal: CancellationSignal,
): Promise<unknown> {
  signal.throwIfAborted();
  if (typeof reference !== "string") throw new TypeError("importPlugin reference must be a string");
  const module = await import(/* @vite-ignore */ reference);
  signal.throwIfAborted();
  return module == null ? undefined : Object.getOwnPropertyDescriptor(module, "default")?.value;
}

export function memoryLoader<Reference>(
  declarations: Iterable<readonly [Reference, AnyPlugin]>,
): Loader<Reference> {
  // Copy the entries so later edits to the caller's table cannot change an Artifact's module.
  const plugins = new Map(synchronousValues(declarations, "Expected synchronous Plugin entries"));
  return (reference, signal) => {
    signal.throwIfAborted();
    if (!plugins.has(reference)) throw new TypeError("Unknown Plugin reference");
    return plugins.get(reference);
  };
}
