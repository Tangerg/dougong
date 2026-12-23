// The protocol of every observable value. React reads one with useSyncExternalStore(value.subscribe, value.get).
export interface Readable<T> {
  readonly get: () => T;
  // Runs the listener after each change, never for the current value. Returns the function that ends it.
  readonly subscribe: (listener: () => void) => () => void;
}

type Outcome<T> = { readonly value: T } | { readonly error: unknown };

interface Observer {
  invalidate(): void;
}

// Counts writes. A value remembers when it last changed, so nobody keeps an old one to notice that.
let clock = 0;
let batching = false;
// What the running calculation reads.
let reading: Set<Value<unknown>> | undefined;
// What the running listeners write.
let writing: Set<Source<unknown>> | undefined;
const waiting = new Set<Subscription>();

// The owner decides by what it has written last. Everyone else gets the value, which stays the same
// until all listeners know it.
export function signal<T>(
  initial: T,
): readonly [value: Readable<T>, set: (value: T) => void, latest: () => T] {
  const source = new Source(initial);
  return [source.view(), (value) => source.set(value), () => source.latest()];
}

export function computed<T>(
  calculate: () => T,
  equals: (previous: T, next: T) => boolean = Object.is,
): Readable<T> {
  return new Computed(calculate, equals).view();
}

// Writes take effect at once. Listeners run when the outermost batch ends.
export function batch<T>(operation: () => T): T {
  if (batching) return operation();
  batching = true;
  try {
    return operation();
  } finally {
    while (waiting.size) notify();
    batching = false;
  }
}

// One round. All listeners see the same values, in whatever order they run, because what one of them
// writes takes effect after the last one and begins the next round.
function notify() {
  // Before the first listener runs, which can change what a bridge reads.
  for (const subscription of waiting) subscription.refresh();
  const written = (writing = new Set());
  for (const subscription of waiting) subscription.notify();
  writing = undefined;
  for (const source of written) source.apply();
}

abstract class Value<T> {
  changedAt = clock;
  readonly #observers = new Set<Observer>();

  // Brings the value and changedAt up to date.
  abstract refresh(): void;
  abstract read(): T;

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
      get: () => {
        reading?.add(this);
        this.refresh();
        return this.read();
      },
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

  // A computed value is for everyone, so it depends only on what everyone gets.
  latest() {
    if (!reading) return this.#latest;
    reading.add(this);
    return this.#value;
  }

  set(value: T) {
    if (reading) throw new TypeError('A computed value cannot write a signal');
    this.#latest = value;
    if (writing) writing.add(this);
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
  // In reading order.
  #sources = new Set<Value<unknown>>();
  #checkedAt = -1;
  // Observers have not been told about a change since the last check, so the next one concerns them.
  #current = false;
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
    this.#current = true;
  }

  read() {
    if (this.#running || !this.#outcome)
      throw new TypeError('A computed value cannot depend on itself');
    if ('error' in this.#outcome) throw this.#outcome.error;
    return this.#outcome.value;
  }

  // The first change ends the check: it may have switched away from the sources read after it.
  #sourcesChanged() {
    for (const source of this.#sources) {
      source.refresh();
      if (source.changedAt > this.#checkedAt) return true;
    }
    return false;
  }

  #recalculate() {
    const previous = this.#sources;
    const outer = reading;
    reading = this.#sources = new Set();
    try {
      const value = this.#calculate();
      const last = this.#outcome;
      if (!last || 'error' in last || !this.#equals(last.value, value)) this.#change({ value });
    } catch (error) {
      this.#change({ error });
    }
    reading = outer;
    if (!this.observed) return;
    for (const source of this.#sources) source.observe(this);
    for (const source of previous) if (!this.#sources.has(source)) source.unobserve(this);
  }

  #change(outcome: Outcome<T>) {
    this.#outcome = outcome;
    this.changedAt = clock;
  }

  invalidate() {
    if (!this.#current) return;
    this.#current = false;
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
    // A computed value knows its sources only after it was calculated.
    source.refresh();
    this.#seenAt = source.changedAt;
    source.observe(this);
  }

  invalidate() {
    waiting.add(this);
  }

  // Its listener already knows a value that has not changed after all.
  refresh() {
    this.#source.refresh();
    if (this.#source.changedAt === this.#seenAt) waiting.delete(this);
    this.#seenAt = this.#source.changedAt;
  }

  notify() {
    waiting.delete(this);
    try {
      this.#listener();
    } catch (error) {
      // The writer did not cause this failure. It surfaces the way a failing DOM listener's does.
      void Promise.reject(error);
    }
  }

  end() {
    waiting.delete(this);
    this.#source.unobserve(this);
  }
}
