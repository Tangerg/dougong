// Generated from shared/runtime-primitives/source-reader.ts.
export type Outcome<T> =
  | { readonly outcome: "value"; readonly value: T }
  | { readonly outcome: "error"; readonly error: unknown };

// A getter may invalidate the source before it returns. Only a read that
// survives without another invalidation can supply a value or an error.
export class SourceReader {
  #reading = false;
  #dirty = false;

  get reading() {
    return this.#reading;
  }

  get dirty() {
    return this.#dirty;
  }

  invalidate() {
    this.#dirty = true;
    return !this.reading;
  }

  read<T>(get: () => T): Outcome<T>;
  read<T>(get: () => T, active: () => boolean): Outcome<T> | undefined;
  read<T>(get: () => T, active?: () => boolean): Outcome<T> | undefined {
    this.#reading = true;
    try {
      let result: Outcome<T>;
      do {
        this.#dirty = false;
        try {
          result = { outcome: "value", value: get() };
        } catch (error) {
          result = { outcome: "error", error };
        }
        if (active && !active()) return;
      } while (this.#dirty);
      return result;
    } finally {
      this.#reading = false;
    }
  }
}
