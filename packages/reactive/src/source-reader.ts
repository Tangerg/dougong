import type { Outcome } from "./signals.js";

// A foreign getter can notify before it returns. The in-flight read consumes
// that invalidation itself, so neither a stale value nor its error starts work.
export class SourceReader {
  #reading = false;
  #dirty = false;

  get dirty() {
    return this.#dirty;
  }

  invalidate() {
    this.#dirty = true;
    return !this.#reading;
  }

  read<T>(get: () => T, active: () => boolean): Outcome<T> | undefined {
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
        if (!active()) return;
      } while (this.#dirty);
      return result;
    } finally {
      this.#reading = false;
    }
  }
}
