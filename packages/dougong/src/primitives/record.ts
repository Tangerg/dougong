interface PlainRecordOptions {
  readonly fields?: ReadonlySet<string>;
  readonly createError?: (message: string) => Error;
}

type RecordField<T> = T extends unknown ? keyof T : never;

type DefiniteField<Field extends string, Whole = Field> = Field extends unknown
  ? [Whole] extends [Field]
    ? {} extends Record<Field, unknown>
      ? never
      : Field
    : never
  : never;

// A finite, exhaustive tuple keeps runtime acceptance a projection of its declaration type.
export function recordFields<T extends object>() {
  return <const Keys extends readonly (RecordField<T> & string)[]>(
    ...keys: Keys & {
      readonly [Index in keyof Keys]: DefiniteField<Keys[Index]>;
    } & (number extends Keys["length"]
        ? never
        : Exclude<RecordField<T>, Keys[number]> extends never
          ? unknown
          : never)
  ): ReadonlySet<string> => new Set(keys);
}

// Declarations and configuration are plain data: a class instance, Map or Date would lose its state.
// An Object.prototype from another realm still ends its prototype chain directly.
function isPlainRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype: object | null = Object.getPrototypeOf(value);
  return prototype === null || Object.getPrototypeOf(prototype) === null;
}

export function plainRecordEntries(
  value: unknown,
  label: string,
  options: PlainRecordOptions = {},
) {
  if (!isPlainRecord(value)) throw recordError(options, `${label} must be a plain record`);
  const entries = Object.entries(value);
  if (options.fields) {
    for (const [key] of entries)
      if (!options.fields.has(key)) throw recordError(options, `${label}: unknown field '${key}'`);
  }
  return entries;
}

export function capturePlainRecord<T extends object>(
  value: T,
  label: string,
  options?: PlainRecordOptions,
): Readonly<T>;
export function capturePlainRecord(
  value: unknown,
  label: string,
  options?: PlainRecordOptions,
): Readonly<Record<string, unknown>>;
export function capturePlainRecord(
  value: unknown,
  label: string,
  options?: PlainRecordOptions,
): Readonly<Record<string, unknown>> {
  const record: Record<string, unknown> = Object.create(null);
  for (const [key, field] of plainRecordEntries(value, label, options)) record[key] = field;
  return Object.freeze(record);
}

function recordError(options: PlainRecordOptions, message: string) {
  return options.createError?.(message) ?? new TypeError(message);
}
