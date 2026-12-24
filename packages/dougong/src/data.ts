type Primitive = string | number | bigint | boolean | symbol | null | undefined;

/** Data that can be frozen as a whole: primitives, and arrays and plain objects of them. */
export type PlainData = Primitive | readonly PlainData[] | { readonly [key: string]: PlainData };

export function captureCloneable(value: unknown): () => unknown {
  const captured = structuredClone(value);
  requireCopied(captured);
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

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!isObject(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === null || Object.getPrototypeOf(prototype) === null;
}

function isPrimitive(value: unknown): value is Primitive {
  return !isObject(value) && typeof value !== 'function';
}

function isObject(value: unknown): value is object {
  return typeof value === 'object' && value !== null;
}

function requireCopied(clone: unknown) {
  const objects = new Set([clone].filter(isObject));
  for (const object of objects)
    for (const part of partsOf(object).filter(isObject)) objects.add(part);
}

// `structuredClone` does not copy shared memory, and the clone of a platform object can stand for
// the same resource as the original.
function partsOf(clone: object): readonly unknown[] {
  if (ArrayBuffer.isView(clone)) return [clone.buffer];
  if (Array.isArray(clone) || isPlainObject(clone)) return Object.values(clone);
  switch (Object.prototype.toString.call(clone)) {
    case '[object Map]':
      return [...(clone as Map<unknown, unknown>)].flat();
    case '[object Set]':
      return [...(clone as Set<unknown>)];
    case '[object Error]':
      return Object.getOwnPropertyNames(clone).map((name) => Reflect.get(clone, name));
    case '[object ArrayBuffer]':
    case '[object Date]':
    case '[object RegExp]':
    case '[object Boolean]':
    case '[object Number]':
    case '[object BigInt]':
    case '[object String]':
      return [];
    default:
      throw new DOMException(
        `${clone.constructor.name} cannot be part of a configuration. Provide it as a Service`,
        'DataCloneError',
      );
  }
}
