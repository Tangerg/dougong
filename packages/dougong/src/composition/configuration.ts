import type { CancellationSignal } from "../primitives/cancellation-signal.js";
import type { StandardSchemaV1 } from "@standard-schema/spec";
import { waitForResult } from "../primitives/wait-for-result.js";
import { plainRecordEntries } from "../primitives/record.js";
import { captureDataArray } from "../primitives/data-array.js";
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

type ConfigurationContainer = ConfigurationValue[] | Record<string, ConfigurationValue>;
interface CaptureFrame {
  readonly target: ConfigurationContainer;
  readonly fields: Iterator<readonly [string | number, unknown]>;
  readonly path: string;
}

// Trust only completed copies from this Core. A frozen application object can still contain getters.
const capturedContainers = new WeakSet<object>();

export function captureConfiguration(input: unknown): ConfigurationValue | undefined {
  if (input === undefined) return undefined;
  const copies = new Map<object, ConfigurationContainer>();
  const stack: CaptureFrame[] = [];
  const capture = (value: unknown, path: string): ConfigurationValue => {
    if (value === null || typeof value === "string" || typeof value === "boolean") return value;
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value !== "object")
      throw new TypeError(`Unsupported configuration value at ${path}`);
    if (capturedContainers.has(value)) return value as ConfigurationValue;
    const previous = copies.get(value);
    if (previous) {
      if (!capturedContainers.has(previous))
        throw new TypeError(`Circular configuration at ${path}`);
      return previous;
    }
    const frame: CaptureFrame = Array.isArray(value)
      ? { target: [], fields: captureDataArray(value, path).entries(), path }
      : { target: Object.create(null), fields: plainRecordEntries(value, path).values(), path };
    copies.set(value, frame.target);
    stack.push(frame);
    return frame.target;
  };
  const root = capture(input, "configuration");
  while (stack.length) {
    const frame = stack[stack.length - 1]!;
    const field = frame.fields.next();
    if (field.done) {
      capturedContainers.add(Object.freeze(frame.target));
      stack.pop();
      continue;
    }
    const [key, value] = field.value;
    if (Array.isArray(frame.target)) frame.target.push(capture(value, `${frame.path}[${key}]`));
    else if (value !== undefined) frame.target[key] = capture(value, `${frame.path}.${key}`);
  }
  return root;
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
