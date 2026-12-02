import type { StandardSchemaV1 } from "@standard-schema/spec";
import { onAbort } from "../primitives/abort.js";
import { capturePlainRecord } from "../primitives/record.js";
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

export function captureConfiguration(input: unknown): ConfigurationValue | undefined {
  const visiting = Symbol("visiting");
  const captured = new Map<object, ConfigurationValue | typeof visiting>();
  const visit = (value: unknown, path: string): ConfigurationValue => {
    if (value === null || typeof value === "string" || typeof value === "boolean") return value;
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value !== "object")
      throw new TypeError(`Unsupported configuration value at ${path}`);
    const previous = captured.get(value);
    if (previous === visiting) throw new TypeError(`Circular configuration at ${path}`);
    if (previous !== undefined) return previous;

    captured.set(value, visiting);
    let copy: ConfigurationValue;
    if (Array.isArray(value)) {
      // Array.from visits holes, so a sparse array is rejected like any other undefined value.
      copy = Object.freeze(Array.from(value, (item, index) => visit(item, `${path}[${index}]`)));
    } else {
      const record: Record<string, ConfigurationValue> = Object.create(null);
      for (const [key, field] of Object.entries(capturePlainRecord(value, path)))
        if (field !== undefined) record[key] = visit(field, `${path}.${key}`);
      copy = Object.freeze(record);
    }
    captured.set(value, copy);
    return copy;
  };
  return input === undefined ? undefined : visit(input, "configuration");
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
