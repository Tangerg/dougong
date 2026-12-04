// Command errors capture their full data. One budget covers the entire serialized diagnostic tree.
export class DiagnosticData {
  #entries: number;
  #characters: number;
  truncated = false;

  constructor(entries = Infinity, characters = Infinity) {
    this.#entries = entries;
    this.#characters = characters;
  }

  entry() {
    if (!this.#entries || !this.#characters) {
      this.truncated = true;
      return false;
    }
    this.#entries--;
    return true;
  }

  text(value: string) {
    if (this.#characters === Infinity) return value;
    const length = Math.min(value.length, this.#characters);
    this.#characters -= length;
    if (length < value.length) this.truncated = true;
    // A substring supplied by the caller or cut here can pin its entire backing string in V8.
    return structuredClone(value.slice(0, length));
  }

  *items<T>(values: ReadonlyArray<T>): Iterable<T> {
    for (let index = 0, length = values.length; index < length && this.entry(); index++) {
      yield values[index]!;
    }
  }
}
