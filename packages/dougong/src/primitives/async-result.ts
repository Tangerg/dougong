// Generated from shared/runtime-primitives/async-result.ts.
type WithoutCallableThen<T> = T extends object
  ? 'then' extends keyof T
    ? Extract<T['then'], (...arguments_: never[]) => unknown> extends never
      ? T
      : never
    : T
  : T;

// Filtering must not narrow the inferred result of a synchronous union. Keeping void's undefined
// value explicit also prevents its permissive return assignment from admitting async callbacks.
export type SynchronousResult<T> = (T & NoInfer<WithoutCallableThen<T>>) | (T & undefined);

// A native SDK receipt can have its own then or catch method. Its internal settlement owns the result.
export function onPromiseSettlement<T>(
  receipt: Promise<T>,
  fulfilled: ((value: T) => void) | undefined,
  rejected: (reason: unknown) => void,
): void {
  Reflect.apply(Promise.prototype.then, receipt, [fulfilled, rejected]);
}

// Reports whether the value is asynchronous, and follows it like await would.
export function observeCompletion(
  value: unknown,
  fulfilled: (value: unknown) => void,
  rejected: (reason: unknown) => void = fulfilled,
): boolean {
  if (typeof (value as Partial<PromiseLike<unknown>> | null | undefined)?.then !== 'function')
    return false;
  onPromiseSettlement(Promise.resolve(value), fulfilled, rejected);
  return true;
}

const ignoreSettlement = () => {};

// Inspect then only after the required protocol is missing. Valid handles and data may expose it.
export function rejectInvalidResult(
  value: unknown,
  message: string,
  onLateValue: (value: unknown) => void = ignoreSettlement,
): never {
  observeCompletion(value, onLateValue, ignoreSettlement);
  throw new TypeError(message);
}

export function assertSynchronous(value: unknown, message: string): void {
  if (observeCompletion(value, ignoreSettlement)) throw new TypeError(message);
}
