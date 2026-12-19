import type { CancellationSignal } from "../primitives/cancellation.js";
import type { StandardSchemaV1 } from "@standard-schema/spec";
import { waitForResult } from "../primitives/wait-for-result.js";
import { plainRecordEntries } from "../primitives/record.js";
import { copyDenseArray } from "../primitives/data-array.js";
import { asyncDisposeSymbol, disposeSymbol } from "../primitives/disposal-runtime.js";
import { ConfigurationValidationError } from "../errors/dougong-error.js";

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

type CaptureFrame = {
  readonly path: string;
  next: number;
} & (
  | { readonly target: unknown[]; readonly fields: undefined }
  | { readonly target: Record<string, unknown>; readonly fields: [string, unknown][] }
);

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
    if (disposeSymbol in value || asyncDisposeSymbol in value)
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
      capturedContainers.add(Object.freeze(frame.target));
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

// Validation is application code: a newer revision detaches this Plan from a validator that never settles.
export async function resolvePluginConfiguration(
  schema: StandardSchemaV1.Props<unknown, unknown> | undefined,
  input: ConfigurationValue | undefined,
  installationId: string,
  validity: CancellationSignal,
): Promise<ConfigurationValue | undefined> {
  validity.throwIfAborted();
  if (!schema) return input;
  const result = await waitForResult(validity, () => schema.validate(input));
  validity.throwIfAborted();
  if (result !== null && (typeof result === "object" || typeof result === "function")) {
    const { issues } = result;
    if (Array.isArray(issues)) {
      throw new ConfigurationValidationError(issues, {
        details: { installation: installationId, phase: "configuration", outcome: "rejected" },
      });
    }
    if (issues === undefined && "value" in result) return captureConfiguration(result.value);
  }
  throw new TypeError(
    `Configuration validator for '${installationId}' must return a value or an issues array`,
  );
}
