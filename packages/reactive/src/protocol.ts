import { onPromiseSettlement } from './async-result.js';
import { rejectRegistration } from './disposal-runtime.js';
import { combineFailures } from './failures.js';

// A synchronous factory can report immediate rollback failures. The owner still joins
// the registered cleanup, including any later failure of its asynchronous work.
export function failAttachment(
  message: string,
  cause: unknown,
  local: readonly unknown[],
  unregister: (() => PromiseLike<void>) | undefined,
): never {
  const errors = [cause, ...local];
  try {
    if (unregister) onPromiseSettlement(Promise.resolve(unregister()), undefined, () => undefined);
  } catch (error) {
    errors.push(error);
  }
  throw combineFailures(errors, message);
}

export function asyncDisposerOf(handle: AsyncDisposable, message: string): () => PromiseLike<void> {
  const dispose = handle?.[Symbol.asyncDispose];
  if (typeof dispose !== 'function') rejectRegistration(handle, Symbol.asyncDispose, message);
  return () => Reflect.apply(dispose, handle, []);
}

export function assertListener(listener: unknown): asserts listener is () => void {
  if (typeof listener !== 'function') {
    throw new TypeError('Signal subscriber must be a function');
  }
}
