export interface Loader<Reference> {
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
    return module;
  };
}

export class MemoryLoader<Reference> implements Loader<Reference> {
  readonly #modules: ReadonlyMap<unknown, unknown>;

  // A copy keeps later changes to the caller's map from changing what this loader serves.
  constructor(modules: ReadonlyMap<Reference, unknown>) {
    this.#modules = new Map(modules);
  }

  readonly load = (reference: Reference, signal: AbortSignal) => {
    signal.throwIfAborted();
    if (!this.#modules.has(reference)) throw new TypeError("Unknown module reference");
    return this.#modules.get(reference);
  };
}
