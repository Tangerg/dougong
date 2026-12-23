export interface Readable<T> {
  /** Returns the same value until something changes. */
  readonly get: () => T;
  /**
   * Calls the listener after every change, never for the current value. Returns the function that
   * ends the subscription.
   */
  readonly subscribe: (listener: () => void) => () => void;
}

type Outcome<T> = { readonly value: T } | { readonly error: unknown };

interface Observer {
  invalidate(): void;
}

let clock = 0;
let batching = false;
let readByCalculation: Set<Value<unknown>> | undefined;
let writtenByListeners: Set<Source<unknown>> | undefined;
const waiting = new Set<Subscription>();

/**
 * Returns a value, its setter and a function that reads the latest write. Writes take effect at
 * once, except in a listener, where they wait until all listeners of the same change have run.
 */
export function signal<T>(
  initial: T,
): readonly [value: Readable<T>, set: (value: T) => void, latest: () => T] {
  const source = new Source(initial);
  return [source.view(), (value) => source.set(value), () => source.latest()];
}

/**
 * Derives a value from those that `calculate` reads. It is calculated after each change while it
 * has subscribers, and otherwise when it is read. A result that `equals` the previous one, by
 * default according to `Object.is`, is not a change.
 */
export function computed<T>(
  calculate: () => T,
  equals: (previous: T, next: T) => boolean = Object.is,
): Readable<T> {
  return new Computed(calculate, equals).view();
}

/** Writes take effect at once. Listeners run once, when the outermost batch ends. */
export function batch<T>(operation: () => T): T {
  if (batching) return operation();
  batching = true;
  try {
    return operation();
  } finally {
    while (waiting.size) runRound();
    batching = false;
  }
}

function runRound() {
  for (const subscription of waiting) subscription.skipUnlessChanged();
  const written = (writtenByListeners = new Set());
  for (const subscription of waiting) subscription.notify();
  writtenByListeners = undefined;
  for (const source of written) source.apply();
}

abstract class Value<T> {
  changedAt = clock;
  readonly #observers = new Set<Observer>();

  abstract refresh(): void;
  abstract read(): T;

  get() {
    readByCalculation?.add(this);
    this.refresh();
    return this.read();
  }

  get observed() {
    return this.#observers.size > 0;
  }

  observe(observer: Observer) {
    this.#observers.add(observer);
  }

  unobserve(observer: Observer) {
    this.#observers.delete(observer);
  }

  protected invalidateObservers() {
    for (const observer of this.#observers) observer.invalidate();
  }

  view(): Readable<T> {
    return Object.freeze({
      get: () => this.get(),
      subscribe: (listener: () => void) => {
        const subscription = new Subscription(this, listener);
        return () => subscription.end();
      },
    });
  }
}

class Source<T> extends Value<T> {
  #value: T;
  #latest: T;

  constructor(value: T) {
    super();
    this.#value = this.#latest = value;
  }

  refresh() {}

  read() {
    return this.#value;
  }

  latest() {
    return readByCalculation ? this.get() : this.#latest;
  }

  set(value: T) {
    if (readByCalculation) throw new TypeError('A computed value cannot write a signal');
    this.#latest = value;
    if (writtenByListeners) writtenByListeners.add(this);
    else this.apply();
  }

  apply() {
    if (Object.is(this.#value, this.#latest)) return;
    this.#value = this.#latest;
    this.changedAt = ++clock;
    batch(() => this.invalidateObservers());
  }
}

class Computed<T> extends Value<T> implements Observer {
  readonly #calculate: () => T;
  readonly #equals: (previous: T, next: T) => boolean;
  #outcome: Outcome<T> | undefined;
  #sources = new Set<Value<unknown>>();
  #checkedAt = -1;
  #invalidated = true;
  #running = false;

  constructor(calculate: () => T, equals: (previous: T, next: T) => boolean) {
    super();
    this.#calculate = calculate;
    this.#equals = equals;
  }

  refresh() {
    if (this.#running || this.#checkedAt === clock) return;
    this.#running = true;
    if (!this.#outcome || this.#sourcesChanged()) this.#recalculate();
    this.#running = false;
    this.#checkedAt = clock;
    this.#invalidated = false;
  }

  read() {
    if (this.#running || !this.#outcome)
      throw new TypeError('A computed value cannot depend on itself');
    if ('error' in this.#outcome) throw this.#outcome.error;
    return this.#outcome.value;
  }

  #sourcesChanged() {
    for (const source of this.#sources) {
      source.refresh();
      if (source.changedAt > this.#checkedAt) return true;
    }
    return false;
  }

  #recalculate() {
    const previous = this.#sources;
    const outer = readByCalculation;
    readByCalculation = this.#sources = new Set();
    try {
      const value = this.#calculate();
      const last = this.#outcome;
      if (!last || 'error' in last || !this.#equals(last.value, value)) this.#change({ value });
    } catch (error) {
      this.#change({ error });
    }
    readByCalculation = outer;
    if (!this.observed) return;
    for (const source of this.#sources) source.observe(this);
    for (const source of previous) if (!this.#sources.has(source)) source.unobserve(this);
  }

  #change(outcome: Outcome<T>) {
    this.#outcome = outcome;
    this.changedAt = clock;
  }

  invalidate() {
    if (this.#invalidated) return;
    this.#invalidated = true;
    this.invalidateObservers();
  }

  override observe(observer: Observer) {
    const first = !this.observed;
    super.observe(observer);
    if (first) for (const source of this.#sources) source.observe(this);
  }

  override unobserve(observer: Observer) {
    super.unobserve(observer);
    if (!this.observed) for (const source of this.#sources) source.unobserve(this);
  }
}

class Subscription implements Observer {
  readonly #source: Value<unknown>;
  readonly #listener: () => void;
  #seenAt: number;

  constructor(source: Value<unknown>, listener: () => void) {
    this.#source = source;
    this.#listener = listener;
    source.refresh();
    this.#seenAt = source.changedAt;
    source.observe(this);
  }

  invalidate() {
    waiting.add(this);
  }

  skipUnlessChanged() {
    this.#source.refresh();
    if (this.#source.changedAt === this.#seenAt) waiting.delete(this);
    this.#seenAt = this.#source.changedAt;
  }

  notify() {
    waiting.delete(this);
    try {
      this.#listener();
    } catch (error) {
      void Promise.reject(error);
    }
  }

  end() {
    waiting.delete(this);
    this.#source.unobserve(this);
  }
}
