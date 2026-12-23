export function captureData<T>(value: T): T {
  return freeze(structuredClone(value));
}

function freeze<T>(value: T): T {
  // Object.freeze throws for a typed array that has elements.
  if (Object.isFrozen(value) || ArrayBuffer.isView(value)) return value;
  Object.freeze(value);
  for (const item of Object.values(value as object)) freeze(item);
  return value;
}
