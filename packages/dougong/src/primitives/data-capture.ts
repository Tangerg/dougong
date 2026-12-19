export type ConfigurationValue =
  | null
  | boolean
  | string
  | number
  | ReadonlyArray<ConfigurationValue>
  | { readonly [key: string]: ConfigurationValue };

export type ReadonlyConfiguration<Value> =
  Value extends Exclude<ConfigurationValue, object>
    ? Value
    : Value extends object
      ? { readonly [Key in keyof Value]: ReadonlyConfiguration<Value[Key]> }
      : Value;

// Trust only completed copies from this Core. A frozen application object can still contain getters.
const capturedContainers = new WeakSet<object>();

function isCapturedValue(value: unknown): value is ConfigurationValue {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value)) ||
    (typeof value === "object" && capturedContainers.has(value))
  );
}

function freezeConfiguration<T extends object>(copy: T): Readonly<T> {
  capturedContainers.add(Object.freeze(copy));
  return copy;
}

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

export function copyPlainRecord(
  value: unknown,
  label: string,
  options?: PlainRecordOptions,
): Record<string, unknown> {
  const record: Record<string, unknown> = Object.create(null);
  for (const [key, field] of plainRecordEntries(value, label, options)) record[key] = field;
  return record;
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
  const record = copyPlainRecord(value, label, options);
  for (const key in record) if (!isCapturedValue(record[key])) return Object.freeze(record);
  return freezeConfiguration(record);
}

function recordError(options: PlainRecordOptions, message: string) {
  return options.createError?.(message) ?? new TypeError(message);
}

// Callers iterate a frozen copy, so the supplier cannot change the elements after validation.
export function captureDataArray<T>(input: ReadonlyArray<T>, label: string): ReadonlyArray<T>;
export function captureDataArray(input: unknown, label: string): ReadonlyArray<unknown>;
export function captureDataArray(input: unknown, label: string): ReadonlyArray<unknown> {
  if (!Array.isArray(input)) throw new TypeError(`${label} must be an array`);
  const values = copyDenseArray(input, label);
  return values.every(isCapturedValue) ? freezeConfiguration(values) : Object.freeze(values);
}

export function copyDenseArray<T>(input: readonly T[], label: string): T[] {
  const values: T[] = [];
  for (let index = 0, length = input.length; index < length; index++) {
    if (!Object.hasOwn(input, index))
      throw new TypeError(`${label} has no element at index ${index}`);
    values.push(input[index]!);
  }
  return values;
}

type CaptureFrame = {
  readonly path: string;
  next: number;
} & (
  | { readonly target: unknown[]; readonly fields: undefined }
  | { readonly target: Record<string, unknown>; readonly fields: [string, unknown][] }
);

export function captureConfiguration(input: unknown): ConfigurationValue | undefined {
  if (input === undefined || isCapturedValue(input)) return input;
  const copies = new Map<object, object>();
  const stack: CaptureFrame[] = [];
  const captureContainer = (value: unknown, path: string) => {
    if (value === null || typeof value !== "object")
      throw new TypeError(`Unsupported configuration value at ${path}`);
    const previous = copies.get(value);
    if (previous) {
      if (!capturedContainers.has(previous))
        throw new TypeError(`Circular configuration at ${path}`);
      return previous;
    }
    if (Symbol.dispose in value || Symbol.asyncDispose in value)
      throw new TypeError(`Resource at ${path} cannot be used as configuration`);
    // Snapshot all sibling getters before descending. The private array copy becomes the result.
    const frame: CaptureFrame = Array.isArray(value)
      ? { target: copyDenseArray(value, path), fields: undefined, path, next: 0 }
      : { target: Object.create(null), fields: plainRecordEntries(value, path), path, next: 0 };
    copies.set(value, frame.target);
    stack.push(frame);
    return frame.target;
  };
  const root = captureContainer(input, "configuration");
  while (stack.length) {
    const frame = stack[stack.length - 1]!;
    const index = frame.next++;
    if (index === (frame.fields ?? frame.target).length) {
      freezeConfiguration(frame.target);
      stack.pop();
      continue;
    }
    if (frame.fields) {
      const [key, value] = frame.fields[index]!;
      if (value === undefined) continue;
      frame.target[key] = isCapturedValue(value)
        ? value
        : captureContainer(value, `${frame.path}.${key}`);
    } else {
      const value = frame.target[index];
      if (!isCapturedValue(value))
        frame.target[index] = captureContainer(value, `${frame.path}[${index}]`);
    }
  }
  return root as ConfigurationValue;
}

export function captureConfigurationRecord(
  input: unknown,
  label: string,
): Readonly<Record<string, ConfigurationValue>> {
  const captured = captureConfiguration(input);
  if (captured === null || typeof captured !== "object" || Array.isArray(captured))
    throw new TypeError(`${label} must be a data record`);
  return captured as Readonly<Record<string, ConfigurationValue>>;
}
