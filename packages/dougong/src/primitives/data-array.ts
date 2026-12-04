// Callers iterate a frozen copy, so the supplier cannot change the elements after validation.
export function captureDataArray<T>(input: ReadonlyArray<T>, label: string): ReadonlyArray<T>;
export function captureDataArray(input: unknown, label: string): ReadonlyArray<unknown>;
export function captureDataArray(input: unknown, label: string): ReadonlyArray<unknown> {
  if (!Array.isArray(input)) throw new TypeError(`${label} must be an array`);
  const values: unknown[] = [];
  for (let index = 0, length = input.length; index < length; index++) {
    if (!Object.hasOwn(input, index))
      throw new TypeError(`${label} has no element at index ${index}`);
    values.push(input[index]);
  }
  return Object.freeze(values);
}
