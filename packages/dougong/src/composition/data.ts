type Primitive = string | number | bigint | boolean | symbol | null | undefined;

/** Data that can be frozen as a whole: primitives, and arrays and plain objects of them. */
export type PlainData = Primitive | readonly PlainData[] | { readonly [key: string]: PlainData };

export function captureCloneable(value: unknown): () => unknown {
  const captured = structuredClone(value);
  return () => structuredClone(captured);
}

export function capturePlainData(
  value: unknown,
  path: string,
  copies = new Map<unknown, PlainData>(),
): PlainData {
  if (isPrimitive(value)) return value;
  const known = copies.get(value);
  if (known) return known;
  const isList = Array.isArray(value);
  if (!isList && !isPlainObject(value))
    throw new TypeError(`'${path}' is neither a primitive, an array nor a plain object`);
  const copy = isList ? Object.assign([], { length: value.length }) : {};
  copies.set(value, copy);
  for (const [key, item] of Object.entries(value))
    Object.defineProperty(copy, key, {
      value: capturePlainData(item, `${path}.${key}`, copies),
      enumerable: true,
    });
  return Object.freeze(copy);
}

function isPrimitive(value: unknown): value is Primitive {
  return value === null || (typeof value !== 'object' && typeof value !== 'function');
}

function isPlainObject(value: object) {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === null || Object.getPrototypeOf(prototype) === null;
}
