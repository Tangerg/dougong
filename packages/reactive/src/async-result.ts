// Generated from shared/runtime-primitives/async-result.ts.
type WithoutCallableThen<T> = T extends object
  ? "then" extends keyof T
    ? Extract<T["then"], (...arguments_: never[]) => unknown> extends never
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

// Ownership must be registered before the callback runs. Await also preserves native receipt semantics.
export async function runDeferred<T>(operation: () => T): Promise<Awaited<T>> {
  await Promise.resolve();
  return await operation();
}

export function assertSynchronous(value: unknown, message: string): void {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) return;
  const then = (value as { readonly then?: unknown }).then;
  if (typeof then !== "function") return;
  // Adopt the method we inspected. A second property read can expose a different outcome.
  void Promise.resolve()
    .then(
      () =>
        new Promise<unknown>((resolve, reject) => {
          Reflect.apply(then, value, [resolve, reject]);
        }),
    )
    .catch(() => undefined);
  throw new TypeError(message);
}
