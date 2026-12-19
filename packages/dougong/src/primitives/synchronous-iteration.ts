import { assertSynchronous } from "./async-result.js";

function invalidIterator(value: unknown, message: string): never {
  assertSynchronous(value, message);
  throw new TypeError(message);
}

function checkedStep<T>(step: IteratorResult<T>) {
  if (!step || (typeof step !== "object" && typeof step !== "function"))
    throw new TypeError("Iterator must return an object");
  // An async next() would otherwise yield undefined indefinitely. Never read
  // then on a real iterator result or on the value it carries.
  if (!("value" in step) && !("done" in step))
    assertSynchronous(step, "Iterator steps must be synchronous");
  return step;
}

export class Iteration<T, Parent> implements IterableIterator<T> {
  readonly parent: Parent;
  readonly #iterator: Iterator<T>;
  readonly #next: Iterator<T>["next"];

  constructor(values: Iterable<T>, parent: Parent, message: string) {
    this.parent = parent;
    const iterate = values?.[Symbol.iterator];
    if (typeof iterate !== "function") invalidIterator(values, message);
    const iterator = Reflect.apply(iterate, values, []);
    // A suspended for-of loop retains the original next method and receiver.
    const next = iterator?.next;
    if (typeof next !== "function") invalidIterator(iterator, message);
    this.#iterator = iterator;
    this.#next = next;
  }

  [Symbol.iterator]() {
    return this;
  }

  next() {
    return checkedStep<T>(Reflect.apply(this.#next, this.#iterator, []));
  }

  return(): IteratorResult<T> {
    const close = this.#iterator.return;
    if (close == null) return { done: true, value: undefined };
    return checkedStep<T>(Reflect.apply(close, this.#iterator, []));
  }
}

// Flat consumers only need the iterator protocol. A traversal also retains its parent at each depth.
export function synchronousValues<T>(values: Iterable<T>, message: string): IterableIterator<T> {
  return new Iteration(values, undefined, message);
}
