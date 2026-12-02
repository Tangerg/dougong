// Callers iterate a frozen copy, so the supplier cannot change the elements after validation.
export function captureDataArray<T>(input: ReadonlyArray<T>, label: string): ReadonlyArray<T>;
export function captureDataArray(input: unknown, label: string): ReadonlyArray<unknown>;
export function captureDataArray(input: unknown, label: string): ReadonlyArray<unknown> {
  if (!Array.isArray(input)) throw new TypeError(`${label} must be an array`);
  return Object.freeze([...input]);
}
