import type { StandardSchemaV1 } from "@standard-schema/spec";
import { onAbort } from "../primitives/abort.js";
import { capturePlainRecord } from "../primitives/record.js";
import { captureDataArray } from "../primitives/data-array.js";
import { ConfigurationValidationError, configurationPhase } from "../contracts/errors.js";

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

const maximumConfigurationDepth = 64;

interface CapturedValue {
  readonly value: ConfigurationValue;
  readonly height: number;
}

export function captureConfiguration(input: unknown): ConfigurationValue | undefined {
  const ancestors = new Set<object>();
  const captured = new Map<object, CapturedValue>();
  const visit = (value: unknown, path: string): CapturedValue => {
    if (value === null || typeof value === "string" || typeof value === "boolean")
      return { value, height: 0 };
    if (typeof value === "number" && Number.isFinite(value)) return { value, height: 0 };
    if (typeof value !== "object" || value === null)
      throw new TypeError(`Unsupported configuration value at ${path}`);
    if (ancestors.has(value)) throw new TypeError(`Circular configuration at ${path}`);
    // Shared input is read once; its cached height must still fit every path that reuses it.
    const known = captured.get(value);
    if (ancestors.size + (known?.height ?? 1) > maximumConfigurationDepth)
      throw new TypeError("Configuration exceeds the supported nesting depth");
    if (known) return known;
    ancestors.add(value);
    let height = 1;
    const member = (raw: unknown, memberPath: string) => {
      const child = visit(raw, memberPath);
      height = Math.max(height, child.height + 1);
      return child.value;
    };
    let result: ConfigurationValue;
    if (Array.isArray(value)) {
      const items = captureDataArray(value, `Configuration array at ${path}`);
      result = Object.freeze(items.map((item, index) => member(item, `${path}[${index}]`)));
    } else {
      const fields = capturePlainRecord(value, path);
      const record: Record<string, ConfigurationValue> = Object.create(null);
      for (const [key, field] of Object.entries(fields)) {
        if (field !== undefined) record[key] = member(field, `${path}.${key}`);
      }
      result = Object.freeze(record);
    }
    ancestors.delete(value);
    const entry = { value: result, height };
    captured.set(value, entry);
    return entry;
  };
  return input === undefined ? undefined : visit(input, "configuration").value;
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
  schema: StandardSchemaV1<unknown, unknown> | undefined,
  input: ConfigurationValue | undefined,
  installationId: string,
  validity?: AbortSignal,
): Promise<ConfigurationValue | undefined> {
  validity?.throwIfAborted();
  if (!schema) return input;
  const response = schema["~standard"].validate(input);
  const result = validity ? await readWhileCurrent(response, validity) : await response;
  validity?.throwIfAborted();
  const { issues } = result;
  if (issues) {
    throw new ConfigurationValidationError(issues, {
      details: { installation: installationId, phase: configurationPhase, outcome: "rejected" },
    });
  }
  const output = (result as StandardSchemaV1.SuccessResult<unknown>).value;
  return Object.is(output, input) ? input : captureConfiguration(output);
}

// Abandoning the wait drops this reaction's resolvers, so a pending validator retains nothing here.
function readWhileCurrent<T>(response: T | PromiseLike<T>, validity: AbortSignal): Promise<T> {
  let waiting: PromiseWithResolvers<T> | undefined = Promise.withResolvers<T>();
  const { promise } = waiting;
  const detach = onAbort(validity, (reason) => {
    waiting?.reject(reason);
    waiting = undefined;
  });
  void Promise.resolve(response).then(
    (result) => waiting?.resolve(result),
    (error) => waiting?.reject(error),
  );
  return promise.finally(() => {
    waiting = undefined;
    detach();
  });
}
