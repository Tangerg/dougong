export function readableOnce<T extends object>(fields: T): T {
  const copy = Array.isArray(fields) ? [] : {};
  for (const [key, value] of Object.entries(fields)) {
    let read = false;
    Object.defineProperty(copy, key, {
      enumerable: true,
      get() {
        if (read) throw new Error(`'${key}' was read twice`);
        read = true;
        return value;
      },
    });
  }
  return copy as T;
}
