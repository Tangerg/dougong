// Generated from tooling/internal/async-result.ts. Run pnpm generate:internal.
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

export function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    typeof (value as { readonly then?: unknown }).then === "function"
  );
}

export function assertSynchronous(value: unknown, message: string): void {
  if (!isThenable(value)) return;
  // Rejecting a synchronous callback must not leave its asynchronous outcome unobserved.
  void Promise.resolve(value).catch(() => undefined);
  throw new TypeError(message);
}
