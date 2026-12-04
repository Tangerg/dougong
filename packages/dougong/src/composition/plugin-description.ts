import type { StandardJSONSchemaV1 } from "@standard-schema/spec";
import { capturePlainRecord, recordFields } from "../primitives/record.js";
import { assertSynchronous } from "../primitives/async-result.js";
import { assertTrimmedText } from "../primitives/text.js";
import { captureConfigurationRecord, type ConfigurationValue } from "./configuration.js";
import { requireCapturedPlugin, type AnyPlugin, type PluginContractDescriptor } from "./plugin.js";

export interface PluginDescriptionOptions {
  readonly jsonSchemaTarget?: StandardJSONSchemaV1.Target;
}

export type PluginConfigurationDescriptor =
  | { readonly status: "schemaAbsent" }
  | { readonly status: "unavailable"; readonly vendor: string }
  | {
      readonly status: "available";
      readonly vendor: string;
      readonly target: StandardJSONSchemaV1.Target;
      readonly input: Readonly<Record<string, ConfigurationValue>>;
      readonly output: Readonly<Record<string, ConfigurationValue>>;
    };

export interface PluginDescriptor extends PluginContractDescriptor {
  readonly configuration: PluginConfigurationDescriptor;
}

const descriptionOptionFields = recordFields<PluginDescriptionOptions>()("jsonSchemaTarget");
const defaultJSONSchemaTarget: StandardJSONSchemaV1.Target = "draft-2020-12";

export function describePlugin(
  plugin: AnyPlugin,
  options: PluginDescriptionOptions = {},
): PluginDescriptor {
  const input = capturePlainRecord(options, "Plugin description options", {
    fields: descriptionOptionFields,
  });
  const target =
    input.jsonSchemaTarget === undefined ? defaultJSONSchemaTarget : input.jsonSchemaTarget;
  assertTrimmedText(target, "JSON Schema target");
  const declaration = requireCapturedPlugin(plugin);
  const schema = declaration.configuration?.["~standard"];
  let configuration: PluginConfigurationDescriptor;
  if (!schema) configuration = Object.freeze({ status: "schemaAbsent" });
  else if (!schema.jsonSchema)
    configuration = Object.freeze({ status: "unavailable", vendor: schema.vendor });
  else {
    const exportOptions = Object.freeze({ target });
    configuration = Object.freeze({
      status: "available",
      vendor: schema.vendor,
      target,
      input: captureJSONSchema(schema.jsonSchema.input(exportOptions)),
      output: captureJSONSchema(schema.jsonSchema.output(exportOptions)),
    });
  }
  return Object.freeze({ ...declaration.contracts, configuration });
}

function captureJSONSchema(value: unknown): Readonly<Record<string, ConfigurationValue>> {
  assertSynchronous(value, "JSON Schema exporters must be synchronous");
  return captureConfigurationRecord(value, "Exported JSON Schema");
}
