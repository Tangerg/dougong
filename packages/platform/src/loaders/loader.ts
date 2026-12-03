import type { AnyPlugin } from "dougong";

export interface Loader<Reference> {
  /** Returns a Plugin declaration, synchronously or asynchronously. Platform validates the result. */
  readonly load: (reference: Reference, signal: AbortSignal) => unknown;
}

// Same-realm imports provide no isolation; authorization cannot constrain admitted code.
export class ImportLoader implements Loader<string> {
  readonly load = async (reference: string, signal: AbortSignal): Promise<unknown> => {
    signal.throwIfAborted();
    if (typeof reference !== "string")
      throw new TypeError("ImportLoader reference must be a string");
    const module = await import(/* @vite-ignore */ reference);
    signal.throwIfAborted();
    return module == null ? undefined : Object.getOwnPropertyDescriptor(module, "default")?.value;
  };
}

export class MemoryLoader<Reference> implements Loader<Reference> {
  readonly #declarations: ReadonlyMap<unknown, AnyPlugin>;

  // A copy keeps later changes to the caller's map from changing what this loader serves.
  constructor(declarations: Iterable<readonly [Reference, AnyPlugin]>) {
    this.#declarations = new Map(declarations);
  }

  readonly load = (reference: Reference, signal: AbortSignal) => {
    signal.throwIfAborted();
    if (!this.#declarations.has(reference)) throw new TypeError("Unknown Plugin reference");
    return this.#declarations.get(reference);
  };
}
