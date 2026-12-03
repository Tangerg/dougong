// A Readable test double whose reads, subscriptions and notifications the test drives directly.
export class ControlledReadable<T> {
  readonly #listeners = new Set<() => void>();
  value: T;
  getError: unknown;
  subscribeError: unknown;
  subscriptionsDisposed = 0;

  constructor(value: T) {
    this.value = value;
  }

  get() {
    if (this.getError !== undefined) {
      const error = this.getError;
      this.getError = undefined;
      throw error;
    }
    return this.value;
  }

  subscribe(listener: () => void): { [Symbol.dispose](): void } {
    if (this.subscribeError !== undefined) throw this.subscribeError;
    this.#listeners.add(listener);
    let active = true;
    return {
      [Symbol.dispose]: () => {
        if (!active) return;
        active = false;
        this.subscriptionsDisposed++;
        this.#listeners.delete(listener);
      },
    };
  }

  notify() {
    for (const listener of [...this.#listeners]) listener();
  }
}
