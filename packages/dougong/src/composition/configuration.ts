import type { StandardSchemaV1 } from "@standard-schema/spec";
import { onAbort } from "../primitives/abort.js";
import { resolveValue, type ResolvedValue } from "../primitives/async-result.js";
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

// Validator results are untrusted. The envelope separates async validation from Promise-shaped configuration values.
export async function resolvePluginConfiguration(
  schema: StandardSchemaV1<unknown, unknown> | undefined,
  input: ConfigurationValue | undefined,
  installationId: string,
  validity?: AbortSignal,
): Promise<ResolvedValue<ConfigurationValue | undefined>> {
  validity?.throwIfAborted();
  if (!schema) return Object.freeze({ value: input });
  const response = schema["~standard"].validate(input);
  const result: unknown = validity
    ? (await readWhileCurrent(response, validity)).value
    : (await resolveValue(response)).value;
  validity?.throwIfAborted();
  if (!result || (typeof result !== "object" && typeof result !== "function")) {
    throw new TypeError(
      `Installation '${installationId}' configuration validator returned a non-object result`,
    );
  }

  const issues = (result as { readonly issues?: unknown }).issues;
  if (issues !== undefined) {
    if (!Array.isArray(issues)) {
      throw new TypeError(
        `Installation '${installationId}' configuration validator returned non-array issues`,
      );
    }
    throw new ConfigurationValidationError(issues as ReadonlyArray<StandardSchemaV1.Issue>, {
      details: { installation: installationId, phase: configurationPhase, outcome: "rejected" },
    });
  }
  if (!("value" in result)) {
    throw new TypeError(
      `Installation '${installationId}' configuration validator returned neither value nor issues`,
    );
  }
  const output = (result as { readonly value: unknown }).value;
  return Object.freeze({ value: Object.is(output, input) ? input : captureConfiguration(output) });
}

// Losing a revision detaches this plan; a non-cooperative validator may finish on its own.
function readWhileCurrent(response: unknown, validity: AbortSignal) {
  let waiting: PromiseWithResolvers<ResolvedValue<unknown>> | undefined =
    Promise.withResolvers<ResolvedValue<unknown>>();
  const { promise } = waiting;
  const detach = onAbort(validity, (reason) => {
    waiting?.reject(reason);
    waiting = undefined;
  });
  void resolveValue(response).then(
    (result) => waiting?.resolve(result),
    (error) => waiting?.reject(error),
  );
  return promise.finally(() => {
    waiting = undefined;
    detach();
  });
}
