// Keeps a copy of data, in the sense of structuredClone. Whoever declared it cannot change the copy,
// and neither can those who share it, because its objects and arrays are frozen.
export function captureData<T>(value: T): T {
  return freeze(structuredClone(value));
}

function freeze<T>(value: T): T {
  // JavaScript cannot freeze the elements of a typed array.
  if (typeof value !== 'object' || value === null || ArrayBuffer.isView(value)) return value;
  // Data can contain itself.
  if (Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const item of Object.values(value)) freeze(item);
  return value;
}
