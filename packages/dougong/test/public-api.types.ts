import type { CancellationSignal } from "../src/index";
import type { StandardJSONSchemaV1, StandardSchemaV1 } from "@standard-schema/spec";
import { assertType, expectTypeOf } from "vitest";
import * as core from "dougong";
import * as contracts from "dougong/contracts";
import {
  batchSnapshotNotifications,
  capturePluginDeclaration,
  capturePlainRecord,
  freezeAbortReason,
  recordFields,
  SerialQueue,
  SnapshotPublisher,
  walkDependencies,
} from "dougong/advanced";
expectTypeOf(core.createHost()).toEqualTypeOf<core.Host>();
expectTypeOf(freezeAbortReason()).toEqualTypeOf<Readonly<Error>>();
const cancellation = Object.assign(new Error("cancelled"), { request: 42 });
expectTypeOf(freezeAbortReason(cancellation)).toEqualTypeOf<Readonly<typeof cancellation>>();
expectTypeOf<core.ConfigurationValidationError["code"]>().toEqualTypeOf<"CONFIGURATION_INVALID">();

expectTypeOf<ConstructorParameters<typeof core.RecordedFailure>>().toEqualTypeOf<
  [error: unknown]
>();
expectTypeOf<typeof core.isError>().toEqualTypeOf<(value: unknown) => value is Error>();
expectTypeOf(new SerialQueue().run<Promise<number>>(() => Promise.resolve(42))).toEqualTypeOf<
  Promise<number>
>();

const capturedDeclaration = capturePlainRecord(
  { name: "declared", payload: { value: 1 } },
  "Declaration",
);
expectTypeOf(capturedDeclaration).toEqualTypeOf<
  Readonly<{ name: string; payload: { value: number } }>
>();
// @ts-expect-error Accepted declaration fields are immutable.
capturedDeclaration.name = "replacement";
capturedDeclaration.payload.value = 2;

interface RecordFieldOptions {
  readonly required: string;
  readonly optional?: number;
}

const allowedFields = recordFields<RecordFieldOptions>()("required", "optional");
expectTypeOf(allowedFields).toEqualTypeOf<ReadonlySet<string>>();
type AlternativeRecordFieldOptions =
  RecordFieldOptions | { readonly required: string; readonly alternative: number };
recordFields<AlternativeRecordFieldOptions>()("required", "optional", "alternative");
// @ts-expect-error Every member's fields belong to a union declaration's accepted-field contract.
recordFields<AlternativeRecordFieldOptions>()("required");
// @ts-expect-error Optional declaration fields still belong to the accepted field contract.
recordFields<RecordFieldOptions>()("required");
// @ts-expect-error Required declaration fields cannot be omitted.
recordFields<RecordFieldOptions>()("optional");
// @ts-expect-error Unknown fields cannot widen the input contract.
recordFields<RecordFieldOptions>()("required", "optional", "unexpected");
const incompleteFields: (keyof RecordFieldOptions)[] = ["required"];
// @ts-expect-error An open-ended array cannot prove that every field was provided.
recordFields<RecordFieldOptions>()(...incompleteFields);
// @ts-expect-error Plain declaration fields are strings, so numeric keys are not representable.
recordFields<{ readonly 0: string }>()();
// @ts-expect-error An index signature cannot define a finite accepted-field set.
recordFields<Record<string, unknown>>()("required");

function rejectUncertainFields(
  field: keyof RecordFieldOptions,
  open: string,
  pattern: `field:${string}`,
) {
  // @ts-expect-error One runtime field cannot cover both members of its union type.
  recordFields<RecordFieldOptions>()(field);
  // @ts-expect-error A union element may repeat an existing field instead of supplying the missing one.
  recordFields<RecordFieldOptions>()("required", field);
  const widenedTuple = [open] as const;
  // @ts-expect-error A finite tuple of open strings cannot enumerate an index signature.
  recordFields<Record<string, unknown>>()(...widenedTuple);
  const patternTuple = [pattern] as const;
  // @ts-expect-error A template index signature also denotes an open field range.
  recordFields<Record<`field:${string}`, unknown>>()(...patternTuple);
}
void rejectUncertainFields;

type PlainService = { readonly id: "plain"; readonly kind: "service" };
type PlainOptional = {
  readonly kind: "optional";
  readonly id: string;
};

expectTypeOf<PlainService>().not.toExtend<contracts.Service<unknown>>();
expectTypeOf<PlainOptional>().not.toExtend<contracts.OptionalService<unknown>>();
expectTypeOf<PlainService>().not.toExtend<contracts.Requirement>();
expectTypeOf<PlainOptional>().not.toExtend<contracts.Requirement>();
// @ts-expect-error Requirement is an identity union, not a value-typed Contract.
expectTypeOf<contracts.Requirement<string>>();

interface Entity {
  readonly id: string;
}

interface User extends Entity {
  readonly email: string;
}

expectTypeOf<contracts.Service<User>>().toExtend<contracts.Requirement>();
expectTypeOf<contracts.OptionalService<User>>().toExtend<contracts.Requirement>();
expectTypeOf<core.Provisions>().toEqualTypeOf<
  Readonly<Record<string, Extract<contracts.Requirement, { readonly kind: "service" }>>>
>();
expectTypeOf<contracts.ContractValue<contracts.Service<User>>>().toEqualTypeOf<User>();
expectTypeOf<core.ResolvedRequirement<contracts.Service<User>>>().toEqualTypeOf<User>();
expectTypeOf<core.ProvidedServices<{ readonly user: contracts.Service<User> }>>().toEqualTypeOf<{
  readonly user: User;
}>();
expectTypeOf<contracts.Service<User>>().not.toExtend<contracts.Service<Entity>>();
expectTypeOf<contracts.Service<Entity>>().not.toExtend<contracts.Service<User>>();
expectTypeOf<contracts.ExtensionPoint<User>>().not.toExtend<contracts.ExtensionPoint<Entity>>();
expectTypeOf<contracts.ExtensionPoint<Entity>>().not.toExtend<contracts.ExtensionPoint<User>>();
expectTypeOf<contracts.Event<User>>().not.toExtend<contracts.Event<Entity>>();
expectTypeOf<contracts.Event<Entity>>().not.toExtend<contracts.Event<User>>();
expectTypeOf<contracts.OptionalService<User>>().not.toExtend<contracts.OptionalService<Entity>>();
expectTypeOf<contracts.OptionalService<Entity>>().not.toExtend<contracts.OptionalService<User>>();
expectTypeOf<core.Contribution<User>>().not.toExtend<core.Contribution<Entity>>();
expectTypeOf<core.Contribution<Entity>>().toExtend<core.Contribution<User>>();
expectTypeOf<ReturnType<core.ContributionView<User>["get"]>>().toEqualTypeOf<
  ReadonlyArray<core.ContributionEntry>
>();
expectTypeOf<core.ContributionView<User>>().toExtend<core.ContributionView<Entity>>();
expectTypeOf<core.ContributionView<Entity>>().not.toExtend<core.ContributionView<User>>();
expectTypeOf<SnapshotPublisher<User>>().toExtend<SnapshotPublisher<Entity>>();
expectTypeOf<SnapshotPublisher<Entity>>().not.toExtend<SnapshotPublisher<User>>();

const CONFIGURATION = contracts.service<string>("surface/configuration");
expectTypeOf<core.PluginAuthoring<void, {}, { then: typeof CONFIGURATION }>>().toBeNever();

const configured = core.definePlugin({
  name: "surface.configured",
  requires: { configuration: CONFIGURATION },
  setup(context) {
    expectTypeOf(context.dependencies.configuration).toEqualTypeOf<string>();
    // @ts-expect-error Dependencies have their own explicit namespace.
    void context.configuration;
  },
});
const plugins: readonly core.AnyPlugin[] = [configured];
expectTypeOf(plugins[0]).toEqualTypeOf<core.AnyPlugin | undefined>();
expectTypeOf<core.AnyPlugin>().not.toExtend<Parameters<typeof core.definePlugin>[0]>();

const schema: StandardSchemaV1<string, number> = {
  "~standard": {
    version: 1,
    vendor: "surface",
    validate: (input) => ({ value: Number(input) }),
  },
};
const parsed = core.definePlugin({
  name: "surface.parsed-configuration",
  configuration: schema,
  setup(_context, value) {
    expectTypeOf(value).toEqualTypeOf<number>();
    void value.toFixed();
  },
});
expectTypeOf<core.Installation<typeof parsed>>().not.toExtend<core.Installation>();
expectTypeOf<core.Installation>().not.toExtend<core.Installation<typeof parsed>>();
function verifyIssuedIdentities(
  host: core.Host,
  change: core.ChangeSet,
  plan: core.Plan,
  installation: core.Installation,
  group: core.Group,
) {
  // @ts-expect-error Copying commands does not issue another draft.
  host.plan({ ...change });
  // @ts-expect-error A copied report has no execution authority.
  host.apply({ ...plan });
  // @ts-expect-error Copying an identity cannot target its Installation.
  change.remove({ ...installation });
  expectTypeOf({ ...installation }).toEqualTypeOf<{ id: string; groupId: string | undefined }>();
  // @ts-expect-error Group membership requires the issued Group.
  change.removeGroup({ ...group });
}
void verifyIssuedIdentities;

type ManagedInstallation = Pick<core.Installation, "id" | "status" | "origin">;
expectTypeOf<core.Installation<typeof parsed>>().toExtend<ManagedInstallation>();
// @ts-expect-error Installation's only parameter is its Plugin declaration.
expectTypeOf<core.Installation<number>>();

const verifyInstallationTypes = (
  host: core.Host,
  change: core.ChangeSet,
  erased: core.AnyPlugin,
) => {
  // @ts-expect-error Structural commands belong to ChangeSet.
  host.install(parsed);
  // @ts-expect-error Installation requires an explicit stable identity.
  change.install(parsed);
  // @ts-expect-error Schema input is required.
  change.install("parsed", { plugin: parsed });
  // @ts-expect-error Schema input is string, not its transformed number output.
  change.install("parsed", { plugin: parsed, configuration: 42 });

  const precise = change.install("parsed", { plugin: parsed, configuration: "42" });
  expectTypeOf(precise).toEqualTypeOf<core.Installation<typeof parsed>>();
  change.configure(precise, "43");
  // @ts-expect-error Updates preserve the Installation declaration's input type.
  change.configure(precise, 43);
  // @ts-expect-error Read-only identities cannot independently change committed state.
  precise.update({ configuration: "44" });
  // @ts-expect-error Origin cannot be advanced separately from its implementation.
  change.configure(precise, "44", { revision: "new" });
  change.replace(precise, { plugin: parsed, configuration: "44", origin: { revision: "new" } });

  const installation = change.install("erased", { plugin: erased, configuration: undefined });
  change.replace(installation, { plugin: erased });
  change.remove(installation);
  expectTypeOf(host.use(CONFIGURATION, (value) => value.length)).toEqualTypeOf<Promise<number>>();
  expectTypeOf(host.useSync(CONFIGURATION, (value) => value.length)).toEqualTypeOf<number>();
  expectTypeOf(
    host.useSync(contracts.optional(CONFIGURATION), (value) => value?.length),
  ).toEqualTypeOf<number | undefined>();
  // @ts-expect-error An asynchronous service operation must be joined by use().
  host.useSync(CONFIGURATION, async (value) => value.length);
  // @ts-expect-error A union with a thenable can escape a synchronous scope.
  host.useSync(contracts.optional(CONFIGURATION), (value) => value ?? Promise.resolve("missing"));
  // @ts-expect-error Explicit void cannot disguise a promise.
  host.useSync<string, void>(CONFIGURATION, async () => {});
  expectTypeOf(host.use(contracts.optional(CONFIGURATION), (value) => value?.length)).toEqualTypeOf<
    Promise<number | undefined>
  >();
  expectTypeOf(
    host.use<string, Promise<number>>(CONFIGURATION, () => Promise.resolve(42)),
  ).toEqualTypeOf<Promise<number>>();
  expectTypeOf(host.plan(change)).toEqualTypeOf<Promise<core.Plan>>();
};
void verifyInstallationTypes;

const text = core.definePlugin<string>({ name: "initial.text", setup() {} });
const number = core.definePlugin<number>({ name: "initial.number", setup() {} });
const unconfigured = core.definePlugin({ name: "initial.unconfigured", setup() {} });
const optional = core.definePlugin<string | undefined>({ name: "initial.optional", setup() {} });
const unknown = core.definePlugin<unknown>({ name: "initial.unknown", setup() {} });

// @ts-expect-error Installation declarations belong to a ChangeSet.
core.createHost({ installations: [] });
// @ts-expect-error Groups are created with parent handles on a ChangeSet.
core.createHost({ groups: [] });

function verifyDynamicInput(plugin: core.AnyPlugin, input: unknown) {
  const change = core.createHost().change();
  change.install("dynamic", { plugin, configuration: input });
}
void verifyDynamicInput;

function rejectUncorrelatedInput(plugin: typeof text | typeof number) {
  const change = core.createHost().change();
  // @ts-expect-error Separate union parameters do not establish a Plugin/input pairing.
  change.install("uncertain", { plugin, configuration: "text" });
  // @ts-expect-error Explicit arguments must preserve the same pairing.
  change.install<typeof plugin>("explicit-uncertain", { plugin, configuration: "text" });
}
void rejectUncorrelatedInput;

const change = core.createHost().change();
change.install("void", { plugin: unconfigured });
change.install("optional", { plugin: optional });
change.install("unknown", { plugin: unknown });
change.install("explicit-void", { plugin: unconfigured, configuration: undefined });
change.install("explicit-optional", { plugin: optional, configuration: "text" });
change.install("explicit-unknown", { plugin: unknown, configuration: { value: 42 } });
// @ts-expect-error A required Plugin input must be supplied.
change.install("required", { plugin: text });
// @ts-expect-error Optional configuration cannot widen the declared input.
change.install("wrong-optional", { plugin: optional, configuration: 42 });
// @ts-expect-error Void does not authorize arbitrary configuration.
change.install("wrong-void", { plugin: unconfigured, configuration: "text" });

function rejectUncorrelatedOptionalInput(plugin: typeof text | typeof unconfigured) {
  // @ts-expect-error A void branch cannot make another Plugin's required input optional.
  change.install("uncertain-optional", { plugin });
}
void rejectUncorrelatedOptionalInput;

function verifyCorrelatedInstallation(
  declaration: core.InstallationDeclaration<typeof text | typeof number>,
  readonlyDeclaration:
    | { readonly plugin: typeof text; readonly configuration: string }
    | { readonly plugin: typeof number; readonly configuration: number },
  optionalDeclaration: core.InstallationDeclaration<typeof text | typeof unconfigured>,
) {
  const installation = change.install("paired", declaration);
  expectTypeOf(installation).toEqualTypeOf<core.Installation<typeof text | typeof number>>();
  expectTypeOf(change.install("readonly", readonlyDeclaration)).toEqualTypeOf<
    core.Installation<typeof text | typeof number>
  >();
  change.install<typeof text | typeof number>("paired", declaration);
  change.remove(installation);

  // @ts-expect-error The handle does not identify which installed branch accepts this input.
  change.configure(installation, "text");
  // @ts-expect-error Explicit Plugin unions do not identify the installed branch either.
  change.configure<typeof text | typeof number>(installation, 42);
  // @ts-expect-error The selected replacement requires configuration, as it does at installation.
  change.replace(installation, { plugin: text });
  change.replace(installation, { plugin: text, configuration: "replacement" });
  change.replace(installation, { plugin: number, configuration: 42 });
  // @ts-expect-error Replacement input remains paired with its own Plugin.
  change.replace(installation, { plugin: text, configuration: 42 });

  const optionalInstallation = change.install("optional", optionalDeclaration);
  // @ts-expect-error A void branch does not authorize dropping the installed branch's input.
  change.configure(optionalInstallation, undefined);
  change.replace(optionalInstallation, { plugin: unconfigured });
  change.replace(optionalInstallation, { plugin: unconfigured, configuration: undefined });
}
void verifyCorrelatedInstallation;

const explicitInstallation = change.install<typeof parsed>("explicit-parsed", {
  plugin: parsed,
  configuration: "42",
});
expectTypeOf(explicitInstallation).toEqualTypeOf<core.Installation<typeof parsed>>();
change.configure<typeof parsed>(explicitInstallation, "43");
// @ts-expect-error Explicit arguments still require schema input, not setup output.
change.install<typeof parsed>("explicit-wrong-schema-input", { plugin: parsed, configuration: 42 });
// @ts-expect-error The former Plugin and options pair is no longer an installation command.
change.install(parsed, { id: "obsolete-call", configuration: "42" });

const unionInput = core.definePlugin<string | number>({ name: "input.union", setup() {} });
const unionInputInstallation = change.install("union-input", {
  plugin: unionInput,
  configuration: "text",
});
change.configure(unionInputInstallation, 42);
change.replace(unionInputInstallation, { plugin: unionInput, configuration: "text" });

function rejectOverlappingInput(plugin: typeof text | typeof unionInput) {
  // @ts-expect-error The string-only Plugin branch does not accept a number.
  change.install("overlapping-input", { plugin, configuration: 42 });
}
void rejectOverlappingInput;

const broadInputSchema: StandardSchemaV1<string | number, number> = {
  "~standard": {
    version: 1,
    vendor: "surface",
    validate: (input) => ({ value: Number(input) }),
  },
};
const parsedBroadInput = core.definePlugin({
  name: "input.parsed-broad",
  configuration: broadInputSchema,
  setup(_context, configuration) {
    expectTypeOf(configuration).toEqualTypeOf<number>();
  },
});
expectTypeOf<typeof parsed>().not.toExtend<typeof parsedBroadInput>();
expectTypeOf<core.Plugin<number, {}, {}, string>>().not.toExtend<
  core.Plugin<number, {}, {}, string | number>
>();

function verifyOverlappingSchemaInputs(
  plugin: typeof parsed | typeof parsedBroadInput,
  useNarrowInput: boolean,
) {
  // @ts-expect-error Equal schema outputs cannot widen a declared Plugin union's input.
  change.install("declared-overlapping-schema", { plugin, configuration: 42 });
  const selected = useNarrowInput ? parsed : parsedBroadInput;
  // @ts-expect-error Schema input covariance cannot collapse an inferred Plugin union.
  change.install("inferred-overlapping-schema", { plugin: selected, configuration: 42 });

  const declaration: core.InstallationDeclaration<typeof parsed | typeof parsedBroadInput> =
    useNarrowInput
      ? { plugin: parsed, configuration: "42" }
      : { plugin: parsedBroadInput, configuration: 42 };
  const installation = change.install("paired", declaration);
  change.configure(installation, "43");
  // @ts-expect-error The update cannot widen the handle to the broader schema input branch.
  change.configure(installation, 43);
  change.replace(installation, { plugin: parsedBroadInput, configuration: 43 });
  // @ts-expect-error The replacement schema requires an input.
  change.replace(installation, { plugin: parsed });
  change.replace(installation, { plugin: parsed, configuration: "43" });

  const narrow = change.install("narrow-schema", { plugin: parsed, configuration: "42" });
  // @ts-expect-error A replacement cannot widen the Plugin inferred from the Installation.
  change.replace(narrow, { plugin: parsedBroadInput, configuration: 43 });
}
void verifyOverlappingSchemaInputs;

const requiringText = core.definePlugin({
  name: "input.requiring-text",
  requires: { configuration: CONFIGURATION },
  setup(_context, _configuration: string) {},
});
function verifySharedInput(installation: core.Installation<typeof text | typeof requiringText>) {
  change.configure(installation, "text");
  change.replace(installation, { plugin: text, configuration: "first" });
  change.replace(installation, { plugin: requiringText, configuration: "second" });
}
void verifySharedInput;

const leftInput = core.definePlugin<"left" | "shared">({ name: "input.left", setup() {} });
const rightInput = core.definePlugin<"right" | "shared">({ name: "input.right", setup() {} });
function verifySharedLiteralInput(
  declaration: core.InstallationDeclaration<typeof leftInput | typeof rightInput>,
) {
  const installation = change.install("paired", declaration);
  change.configure(installation, "shared");
  // @ts-expect-error The right Plugin cannot consume the left-only input.
  change.configure(installation, "left");
  // @ts-expect-error The left Plugin cannot consume the right-only input.
  change.configure(installation, "right");
}
void verifySharedLiteralInput;

const optionalNumber = core.definePlugin<number | undefined>({
  name: "input.optional-number",
  setup() {},
});
function verifySharedOptionalInput(
  installation: core.Installation<typeof optional | typeof optionalNumber>,
) {
  change.configure(installation, undefined);
  // @ts-expect-error The optional string branch still rejects a number.
  change.configure(installation, 42);
  // @ts-expect-error The optional number branch still rejects a string.
  change.configure(installation, "text");
}
void verifySharedOptionalInput;

const structuredInput = core.definePlugin<{
  mode: "text" | "number";
  pair: [string, number];
}>({ name: "input.structured", setup() {} });
change.install("structured-input", {
  plugin: structuredInput,
  configuration: { mode: "text", pair: ["text", 42] },
});

const defaultingSchema: StandardSchemaV1<string | undefined, number> = {
  "~standard": {
    version: 1,
    vendor: "surface",
    validate: (input) => ({ value: Number(input ?? 0) }),
  },
};
const defaulting = core.definePlugin({
  name: "input.defaulting",
  configuration: defaultingSchema,
  setup(_context, value) {
    expectTypeOf(value).toEqualTypeOf<number>();
  },
});
change.install("defaulting", { plugin: defaulting });
change.install("explicit-defaulting", { plugin: defaulting, configuration: "42" });
// @ts-expect-error Schema defaults do not authorize setup output as installation input.
change.install("wrong-defaulting", { plugin: defaulting, configuration: 42 });

declare const configurationBrand: unique symbol;
type BrandedNumber = number & { readonly [configurationBrand]: "port" };
type BrandedString = string & { readonly [configurationBrand]: "label" };
type BrandedBoolean = boolean & { readonly [configurationBrand]: "enabled" };

function verifyReadonlyConfigurationTypes(
  brandedSchema: StandardSchemaV1<
    string,
    { port: BrandedNumber; label: BrandedString; enabled: BrandedBoolean }
  >,
) {
  interface ConfigurationInput {
    source: string;
    labels: string[];
  }

  interface ConfigurationOutput {
    nested: { limit: number };
    values: number[];
    pair: [name: string, options: { enabled: boolean }];
    optional?: { names: string[] };
    choice:
      { mode: "automatic"; retry: { attempts: number } } | { mode: "manual"; schedule: string[] };
  }

  type ReadonlyOutput = {
    readonly nested: { readonly limit: number };
    readonly values: readonly number[];
    readonly pair: readonly [name: string, options: { readonly enabled: boolean }];
    readonly optional?: { readonly names: readonly string[] };
    readonly choice:
      | { readonly mode: "automatic"; readonly retry: { readonly attempts: number } }
      | { readonly mode: "manual"; readonly schedule: readonly string[] };
  };

  const output: ConfigurationOutput = {
    nested: { limit: 1 },
    values: [1],
    pair: ["primary", { enabled: true }],
    choice: { mode: "automatic", retry: { attempts: 2 } },
  };
  const schema: StandardSchemaV1<ConfigurationInput, ConfigurationOutput> = {
    "~standard": { version: 1, vendor: "configuration-types", validate: () => ({ value: output }) },
  };
  const configured = core.definePlugin({
    name: "configuration.readonly-output",
    configuration: schema,
    setup(_context, configuration) {
      expectTypeOf(configuration).toEqualTypeOf<ReadonlyOutput>();
      expectTypeOf(configuration.values.map((value) => value + 1)).toEqualTypeOf<number[]>();
      // @ts-expect-error Setup cannot replace captured record fields.
      configuration.nested = { limit: 2 };
      // @ts-expect-error Nested captured data does not grant mutation authority.
      configuration.nested.limit++;
      // @ts-expect-error Captured arrays expose no mutating methods.
      configuration.values.push(2);
      // @ts-expect-error Tuple positions are captured data too.
      configuration.pair[0] = "replacement";
      // @ts-expect-error Tuple members retain the same deep readonly boundary.
      configuration.pair[1].enabled = false;
      if (configuration.optional) {
        expectTypeOf(configuration.optional.names).toEqualTypeOf<readonly string[]>();
        // @ts-expect-error Optional fields do not bypass nested readonly capture.
        configuration.optional.names.push("replacement");
      }
      if (configuration.choice.mode === "automatic") {
        expectTypeOf(configuration.choice.retry.attempts).toEqualTypeOf<number>();
        // @ts-expect-error Union narrowing preserves the readonly output view.
        configuration.choice.retry.attempts = 3;
      } else {
        expectTypeOf(configuration.choice.schedule).toEqualTypeOf<readonly string[]>();
        // @ts-expect-error Every configuration union branch is deeply readonly.
        configuration.choice.schedule.push("later");
      }
    },
  });

  expectTypeOf<
    StandardSchemaV1.InferInput<NonNullable<typeof configured.configuration>>
  >().toEqualTypeOf<ConfigurationInput>();
  expectTypeOf<
    StandardSchemaV1.InferOutput<NonNullable<typeof configured.configuration>>
  >().toEqualTypeOf<ConfigurationOutput>();
  expectTypeOf<
    core.InstallationDeclaration<typeof configured>["configuration"]
  >().toEqualTypeOf<ConfigurationInput>();
  expectTypeOf<Parameters<typeof configured.setup>[1]>().toEqualTypeOf<ReadonlyOutput>();

  const input: ConfigurationInput = { source: "primary", labels: ["one"] };
  input.labels.push("two");
  output.values.push(2);
  const host = core.createHost();
  const change = host.change();
  const installation = change.install("replacement", { plugin: configured, configuration: input });
  change.configure(installation, input);
  change.replace(installation, { plugin: configured, configuration: input });
  // @ts-expect-error Readonly setup output cannot replace the schema's distinct input.
  change.install("wrong-input", { plugin: configured, configuration: output });
  // @ts-expect-error Required schema input remains required.
  change.install("missing-input", { plugin: configured });
  // @ts-expect-error Configuration-only updates still require schema input.
  change.configure(installation, output);

  interface PlainConfiguration {
    port: number;
    endpoints: { path: string }[];
  }

  const schemaFree = core.definePlugin<PlainConfiguration>({
    name: "configuration.schema-free",
    setup(_context, configuration) {
      expectTypeOf(configuration).toEqualTypeOf<{
        readonly port: number;
        readonly endpoints: ReadonlyArray<{ readonly path: string }>;
      }>();
      // @ts-expect-error A schema-free declaration has the same captured output boundary.
      configuration.port++;
      // @ts-expect-error Plain interfaces do not need an index signature to become deeply readonly.
      configuration.endpoints[0]!.path = "replacement";
    },
  });
  expectTypeOf<
    core.InstallationDeclaration<typeof schemaFree>["configuration"]
  >().toEqualTypeOf<PlainConfiguration>();
  change.install("schema-free", {
    plugin: schemaFree,
    configuration: { port: 8080, endpoints: [] },
  });
  // @ts-expect-error Schema absence does not make a typed configuration input optional.
  change.install("missing-schema-free-input", { plugin: schemaFree });

  const annotated: core.PluginAuthoring<ConfigurationOutput, {}, {}, ConfigurationInput> = {
    name: "configuration.annotated",
    configuration: schema,
    setup(_context, configuration) {
      expectTypeOf(configuration).toEqualTypeOf<ReadonlyOutput>();
      // @ts-expect-error Authoring annotations expose the same readonly output as core.definePlugin.
      configuration.values.splice(0, 1);
    },
  };
  change.install("annotated", { plugin: core.definePlugin(annotated), configuration: input });

  const inferred = core.definePlugin({
    name: "configuration.inferred",
    setup(_context, configuration: { readonly port: number }) {
      expectTypeOf(configuration.port).toEqualTypeOf<number>();
    },
  });
  change.install("inferred", { plugin: inferred, configuration: { port: 8080 } });
  // @ts-expect-error Inference from a setup annotation still preserves the configuration shape.
  change.install("wrong-inferred", { plugin: inferred, configuration: "8080" });

  const defaultingSchema: StandardSchemaV1<ConfigurationInput | undefined, ConfigurationOutput> = {
    "~standard": { version: 1, vendor: "configuration-types", validate: () => ({ value: output }) },
  };
  const defaulting = core.definePlugin({
    name: "configuration.defaulting",
    configuration: defaultingSchema,
    setup(_context, configuration) {
      expectTypeOf(configuration).toEqualTypeOf<ReadonlyOutput>();
    },
  });
  change.install("defaulting", { plugin: defaulting });
  change.install("defaulting-input", { plugin: defaulting, configuration: input });
  // @ts-expect-error Optional schema input does not accept the output type.
  change.install("wrong-defaulting", { plugin: defaulting, configuration: output });

  const choice = core.definePlugin<ConfigurationOutput["choice"]>({
    name: "configuration.union",
    setup(_context, configuration) {
      expectTypeOf(configuration).toEqualTypeOf<ReadonlyOutput["choice"]>();
    },
  });
  change.install("automatic", {
    plugin: choice,
    configuration: { mode: "automatic", retry: { attempts: 2 } },
  });
  change.install("manual", { plugin: choice, configuration: { mode: "manual", schedule: [] } });

  const branded = core.definePlugin({
    name: "configuration.branded-primitives",
    configuration: brandedSchema,
    setup(_context, configuration) {
      expectTypeOf(configuration.port).toEqualTypeOf<BrandedNumber>();
      expectTypeOf(configuration.label).toEqualTypeOf<BrandedString>();
      expectTypeOf(configuration.enabled).toEqualTypeOf<BrandedBoolean>();
      expectTypeOf(configuration.port + 1).toEqualTypeOf<number>();
      expectTypeOf(configuration.label.toLowerCase()).toEqualTypeOf<string>();
    },
  });
  change.install("branded", { plugin: branded, configuration: "input" });

  const unknown = core.definePlugin<unknown>({
    name: "configuration.unknown",
    setup(_context, configuration) {
      expectTypeOf(configuration).toEqualTypeOf<unknown>();
    },
  });
  const empty = core.definePlugin({
    name: "configuration.empty",
    setup(_context, configuration) {
      expectTypeOf(configuration).toEqualTypeOf<void>();
    },
  });
  change.install("unknown", { plugin: unknown, configuration: input });
  change.install("empty", { plugin: empty });
}
void verifyReadonlyConfigurationTypes;

expectTypeOf<core.Installation["status"]>().toEqualTypeOf<core.InstallationState>();
expectTypeOf<core.HostSnapshot["error"]>().toEqualTypeOf<core.ErrorSnapshot | undefined>();
expectTypeOf<ReturnType<core.ChangeSet["replace"]>>().toEqualTypeOf<void>();
expectTypeOf<ReturnType<core.ChangeSet["configure"]>>().toEqualTypeOf<void>();
expectTypeOf<ReturnType<core.ChangeSet["remove"]>>().toEqualTypeOf<void>();
// @ts-expect-error Ownership groups do not duplicate execution state.
expectTypeOf<core.Group["status"]>();
// @ts-expect-error Live service references must be borrowed.
expectTypeOf<core.Host["get"]>();
// @ts-expect-error Snapshot reads and subscriptions share one diagnostics view.
expectTypeOf<core.Host["inspect"]>();
expectTypeOf<ReturnType<core.Host["diagnostics"]["get"]>>().toEqualTypeOf<core.HostSnapshot>();
expectTypeOf<core.ApplyResult>().toEqualTypeOf<{
  readonly stateRevision: number;
  readonly affectedInstallations: ReadonlyArray<string>;
}>();
expectTypeOf<core.Plan["report"]["baseStateRevision"]>().toEqualTypeOf<number>();
expectTypeOf<core.Resource>().toEqualTypeOf<Disposable | AsyncDisposable>();

type NarrowLogger = {
  debug(message: string): void;
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
};
expectTypeOf<NarrowLogger>().not.toExtend<core.Logger>();

function verifyLoggerReturns() {
  const synchronousMethod: () => void = () => undefined;
  const asynchronousMethod = async () => undefined;
  core.createHost({ log: synchronousMethod });
  core.createHost({
    // @ts-expect-error Instance logging must complete synchronously.
    log: asynchronousMethod,
  });
}
void verifyLoggerReturns;

expectTypeOf<NonNullable<core.HostOptions["onError"]>>().toEqualTypeOf<
  (error: unknown) => core.Awaitable<void>
>();

expectTypeOf<ReturnType<core.LifetimeContext["child"]>>().toEqualTypeOf<core.ChildLifetime>();
expectTypeOf<Parameters<core.EventOperations["on"]>[2]>().toEqualTypeOf<
  core.LifetimeContext | undefined
>();
expectTypeOf<Parameters<core.ContributionOperations["add"]>[3]>().toEqualTypeOf<
  core.LifetimeContext | undefined
>();
expectTypeOf<core.Task<number>["result"]>().toEqualTypeOf<Promise<number>>();
const verifyResultTypes = (
  lifetime: core.LifetimeContext,
  values: core.ContributionView<User>,
  user: core.ContributionEntry,
) => {
  expectTypeOf(lifetime.spawn(() => 1).result).toEqualTypeOf<Promise<number>>();
  expectTypeOf(lifetime.spawn(async () => 1).result).toEqualTypeOf<Promise<number>>();
  expectTypeOf(lifetime.spawn<Promise<number>>(() => Promise.resolve(42)).result).toEqualTypeOf<
    Promise<number>
  >();
  expectTypeOf(values.use(user, (value) => value.email)).toEqualTypeOf<Promise<string>>();
  expectTypeOf(values.use(user, async (value) => value.email)).toEqualTypeOf<Promise<string>>();
  expectTypeOf(values.use<Promise<number>>(user, () => Promise.resolve(42))).toEqualTypeOf<
    Promise<number>
  >();
};
void verifyResultTypes;
expectTypeOf<core.ChildLifetime>().toExtend<AsyncDisposable>();
// @ts-expect-error An Instance's shutdown authority belongs to its Engine.
expectTypeOf<core.LifetimeContext[typeof Symbol.asyncDispose]>();

type NarrowLifetime = Omit<core.LifetimeContext, "child"> & {
  readonly child: (label: "known") => core.ChildLifetime;
};
expectTypeOf<NarrowLifetime>().not.toExtend<core.LifetimeContext>();
expectTypeOf<core.EventArguments<void>>().toEqualTypeOf<[payload?: void]>();

const descriptiveSchema: StandardSchemaV1<string, number> & StandardJSONSchemaV1<string, number> = {
  "~standard": {
    version: 1,
    vendor: "surface",
    validate: (input) => ({ value: Number(input) }),
    jsonSchema: { input: () => ({ type: "string" }), output: () => ({ type: "number" }) },
  },
};
const descriptive = core.definePlugin({
  name: "surface.descriptive",
  configuration: descriptiveSchema,
  setup(_context, configuration) {
    expectTypeOf(configuration).toEqualTypeOf<number>();
  },
});
const description = core.describePlugin(descriptive);
expectTypeOf(description).toEqualTypeOf<core.PluginDescriptor>();
if (description.configuration.status === "available") {
  expectTypeOf(description.configuration.target).toEqualTypeOf<StandardJSONSchemaV1.Target>();
  expectTypeOf(description.configuration.input).toEqualTypeOf<
    Readonly<Record<string, core.ConfigurationValue>>
  >();
}

function verifyPluginDescriptorTypes() {
  type DescribedRequirement = core.PluginDescriptor["requires"][number];

  assertType<ReadonlyArray<DescribedRequirement>>([
    { alias: "required", id: "description/required", kind: "service", optional: false },
    { alias: "optional", id: "description/optional", kind: "service", optional: true },
    {
      alias: "contributions",
      id: "description/contributions",
      kind: "extensionPoint",
      optional: false,
    },
  ]);

  // @ts-expect-error Only Services can be optional requirements.
  assertType<DescribedRequirement>({
    alias: "invalid",
    id: "description/invalid",
    kind: "extensionPoint",
    optional: true,
  });

  function readRequirement(requirement: DescribedRequirement) {
    if (requirement.kind === "extensionPoint") {
      expectTypeOf(requirement.optional).toEqualTypeOf<false>();
    } else {
      expectTypeOf(requirement.optional).toEqualTypeOf<boolean>();
    }
  }

  assertType<core.PluginConfigurationDescriptor>({ status: "schemaAbsent" });
  // @ts-expect-error Schema absence no longer claims that no configuration exists.
  assertType<core.PluginConfigurationDescriptor>({ status: "none" });

  void readRequirement;
}
void verifyPluginDescriptorTypes;

const plannedDeclaration: core.DeclarationSnapshot = {
  plugin: { name: "planned", requires: [], provides: [] },
  origin: undefined,
};
// @ts-expect-error Required Service bindings always identify their provider in an executable graph.
assertType<core.BindingReport>({
  installation: "planned",
  contract: "planned/value",
  optional: false,
  provider: undefined,
});
assertType<core.BindingReport>({
  installation: "planned",
  contract: "planned/value",
  optional: true,
  provider: undefined,
});

function verifyBindingProvider(binding: core.BindingReport) {
  if (binding.optional) {
    expectTypeOf(binding.provider).toEqualTypeOf<string | undefined>();
  } else {
    expectTypeOf(binding.provider).toEqualTypeOf<string>();
  }
}
void verifyBindingProvider;

assertType<core.PlanOperation>({
  kind: "install",
  id: "planned",
  before: undefined,
  // @ts-expect-error Installation requires the declaration that will be installed.
  after: undefined,
});
assertType<core.PlanOperation>({
  kind: "remove",
  id: "planned",
  before: plannedDeclaration,
  // @ts-expect-error Removal cannot have a declaration after the change.
  after: plannedDeclaration,
});
type ChangedServices = Extract<core.InstallationImpact, { kind: "providerChanged" }>["services"];
// @ts-expect-error Each changed binding identifies its Service.
assertType<ChangedServices>([{ provider: "provider" }]);
// @ts-expect-error A changed binding identifies at least one actual provider.
assertType<ChangedServices>([{ contract: "planned/value" }]);
assertType<core.InstallationImpact>({
  installation: "planned",
  kind: "updated",
  // @ts-expect-error Direct declaration changes carry no indirect Service changes.
  services: [],
});

expectTypeOf<core.InstallationImpact["kind"]>().toEqualTypeOf<
  "installed" | "updated" | "removed" | "providerChanged"
>();

function verifyReportCorrelations(operation: core.PlanOperation, impact: core.InstallationImpact) {
  if (operation.kind === "install") {
    expectTypeOf(operation.before).toEqualTypeOf<undefined>();
    expectTypeOf(operation.after.plugin.name).toEqualTypeOf<string>();
  } else if (operation.kind === "replace" || operation.kind === "configure") {
    expectTypeOf(operation.before.plugin.name).toEqualTypeOf<string>();
    expectTypeOf(operation.after.plugin.name).toEqualTypeOf<string>();
  } else if (operation.kind === "remove") {
    expectTypeOf(operation.before.plugin.name).toEqualTypeOf<string>();
    expectTypeOf(operation.after).toEqualTypeOf<undefined>();
  }
  if (impact.kind === "providerChanged") {
    for (const change of impact.services) {
      expectTypeOf(change.contract).toEqualTypeOf<string>();
      expectTypeOf(change.provider ?? change.previousProvider).toEqualTypeOf<string>();
    }
  }
}
void verifyReportCorrelations;

function verifySynchronousSnapshotCallbacks(
  view: core.SnapshotView<number>,
  contributions: core.ContributionView<string>,
  asynchronous: PromiseLike<void>,
  uncertain: boolean,
  synchronous: () => void,
) {
  new SnapshotPublisher(() => 0, synchronous);
  new SnapshotPublisher<number>(() => 0, synchronous);
  new SnapshotPublisher(
    () => 0,
    (error) => {
      expectTypeOf(error).toEqualTypeOf<unknown>();
    },
  );
  new SnapshotPublisher(
    () => 0,
    // @ts-expect-error Snapshot error reporting must finish inside the failed notification.
    async () => undefined,
  );
  new SnapshotPublisher<number>(
    () => 0,
    // @ts-expect-error Explicit snapshot types cannot erase an asynchronous reporter result.
    async () => undefined,
  );
  new SnapshotPublisher(
    () => 0,
    // @ts-expect-error Structural PromiseLike reporters cannot extend the notification boundary.
    () => asynchronous,
  );
  new SnapshotPublisher(
    () => 0,
    // @ts-expect-error Snapshot error reporters perform side effects without a business result.
    () => 1,
  );

  view.subscribe(() => undefined);
  view.subscribe(() => 1);
  view.subscribe(() => (uncertain ? 1 : "unavailable"));
  view.subscribe(() => ({ pending: asynchronous }));
  view.subscribe(synchronous);
  view.subscribe<void>(synchronous);
  contributions.subscribe(() => undefined);
  core.retainContributions(contributions, (values) => values, synchronous);
  batchSnapshotNotifications(() => undefined);
  batchSnapshotNotifications(() => 1);
  batchSnapshotNotifications(() => (uncertain ? 1 : "unavailable"));
  batchSnapshotNotifications(() => ({ pending: asynchronous }));
  batchSnapshotNotifications(synchronous);
  batchSnapshotNotifications<void>(synchronous);

  // @ts-expect-error Snapshot notifications cannot own an asynchronous subscriber continuation.
  view.subscribe(async () => undefined);
  // @ts-expect-error Explicit void cannot erase a visible asynchronous subscriber result.
  view.subscribe<void>(async () => undefined);
  // @ts-expect-error Structural PromiseLike callbacks cannot extend a snapshot notification.
  view.subscribe(() => asynchronous);
  // @ts-expect-error Every subscriber branch must finish within the notification boundary.
  view.subscribe(() => (uncertain ? undefined : asynchronous));
  // @ts-expect-error Contribution views use the same synchronous snapshot protocol.
  contributions.subscribe(async () => undefined);
  core.retainContributions(
    contributions,
    (values) => values,
    // @ts-expect-error A retained reader's change callback is the source's snapshot subscriber.
    async () => undefined,
  );
  // @ts-expect-error A publication batch ends before an asynchronous callback settles.
  batchSnapshotNotifications(async () => undefined);
  // @ts-expect-error Explicit void cannot erase a visible asynchronous publication result.
  batchSnapshotNotifications<void>(async () => undefined);
  // @ts-expect-error Structural PromiseLike callbacks cannot extend the publication batch.
  batchSnapshotNotifications(() => asynchronous);
  // @ts-expect-error Every publication batch branch must finish before the batch is closed.
  batchSnapshotNotifications(() => (uncertain ? undefined : asynchronous));
}
void verifySynchronousSnapshotCallbacks;

function verifySnapshotThenableCallbacks(
  view: core.SnapshotView<number>,
  contributions: core.ContributionView<string>,
  completing: { readonly then: (fulfill: (value: number) => void) => void },
  optionalThen: { readonly then?: (fulfill: (value: number) => void) => void },
  mixedThen: { readonly then: string | ((fulfill: (value: number) => void) => void) },
  indexedThen: Readonly<Record<string, (fulfill: (value: number) => void) => void>>,
  textThenData: { readonly then: string },
  undefinedThenData: { readonly then: undefined },
  data: { readonly then?: string },
  uncertain: boolean,
) {
  view.subscribe(() => textThenData);
  view.subscribe(() => undefinedThenData);
  view.subscribe(() => data);
  view.subscribe(() => ({ pending: completing }));
  batchSnapshotNotifications(() => textThenData);
  batchSnapshotNotifications(() => undefinedThenData);
  batchSnapshotNotifications(() => data);
  batchSnapshotNotifications(() => ({ pending: completing }));

  // @ts-expect-error Runtime thenable adoption does not require PromiseLike's chained return type.
  view.subscribe(() => completing);
  // @ts-expect-error An optional callable then can still begin asynchronous work.
  view.subscribe(() => optionalThen);
  // @ts-expect-error Every possible then property must be non-callable at a synchronous boundary.
  view.subscribe(() => mixedThen);
  // @ts-expect-error A synchronous alternative does not authorize a thenable result.
  view.subscribe(() => (uncertain ? 0 : completing));
  // @ts-expect-error Contribution subscriptions share the SnapshotView thenable boundary.
  contributions.subscribe(() => completing);
  // @ts-expect-error A string index signature can also declare a callable then property.
  view.subscribe(() => indexedThen);
  // @ts-expect-error Publication must finish before any thenable continuation, regardless of its signature.
  batchSnapshotNotifications(() => completing);
  // @ts-expect-error Optional thenables cannot extend a publication batch.
  batchSnapshotNotifications(() => optionalThen);
  // @ts-expect-error A callable then branch cannot extend a publication batch.
  batchSnapshotNotifications(() => mixedThen);
  // @ts-expect-error An indexed callable then cannot extend a publication batch.
  batchSnapshotNotifications(() => indexedThen);
  // @ts-expect-error Every publication result branch must be synchronous.
  batchSnapshotNotifications(() => (uncertain ? undefined : completing));
}
void verifySnapshotThenableCallbacks;

expectTypeOf<
  ReturnType<typeof core.createCancellation>["signal"]
>().toEqualTypeOf<CancellationSignal>();
expectTypeOf<AbortSignal>().not.toExtend<CancellationSignal>();
expectTypeOf<
  Pick<CancellationSignal, keyof CancellationSignal>
>().not.toExtend<CancellationSignal>();

function verifySynchronousAbortCallbacks(
  signal: CancellationSignal,
  synchronous: () => void,
  pending: PromiseLike<void>,
  completing: { readonly then: (fulfill: (value: number) => void) => void },
  uncertain: boolean,
) {
  signal.onAbort((reason) => {
    expectTypeOf(reason).toEqualTypeOf<unknown>();
  });
  signal.onAbort(synchronous);
  signal.onAbort<void>(synchronous);
  signal.onAbort(() => 1);
  signal.onAbort(() => (uncertain ? 1 : "cancelled"));
  signal.onAbort(() => ({ pending }));

  // @ts-expect-error Cancellation observation cannot own an asynchronous callback continuation.
  signal.onAbort(async () => undefined);
  // @ts-expect-error Explicit void cannot discard a visible Promise result.
  signal.onAbort<void>(async () => undefined);
  // @ts-expect-error A PromiseLike callback has the same asynchronous ownership requirement.
  signal.onAbort(() => pending);
  // @ts-expect-error Runtime thenables need no PromiseLike chained return to start asynchronous work.
  signal.onAbort(() => completing);
  // @ts-expect-error Every callback branch must finish before cancellation notification returns.
  signal.onAbort(() => (uncertain ? undefined : pending));
}
void verifySynchronousAbortCallbacks;

function verifyAcquiredResourceTypes(
  lifetime: core.LifetimeContext,
  structural: PromiseLike<core.Resource>,
  uncertain: boolean,
) {
  const synchronous = { value: 1, [Symbol.dispose]() {} };
  const asynchronous = { value: "value", async [Symbol.asyncDispose]() {} };
  const thenable = {
    // oxlint-disable-next-line unicorn/no-thenable -- Acquisition accepts the structural fulfillment protocol.
    then(fulfill: (resource: typeof synchronous) => void) {
      fulfill(synchronous);
    },
  };
  expectTypeOf(lifetime.acquire(() => synchronous)).toEqualTypeOf<Promise<typeof synchronous>>();
  expectTypeOf(lifetime.acquire(async () => asynchronous)).toEqualTypeOf<
    Promise<typeof asynchronous>
  >();
  expectTypeOf(lifetime.acquire(() => structural)).toEqualTypeOf<Promise<core.Resource>>();
  expectTypeOf(lifetime.acquire(() => thenable)).toEqualTypeOf<Promise<typeof synchronous>>();
  expectTypeOf(lifetime.acquire(() => (uncertain ? synchronous : asynchronous))).toEqualTypeOf<
    Promise<typeof synchronous | typeof asynchronous>
  >();
  expectTypeOf(
    lifetime.acquire(() => (uncertain ? Promise.resolve(synchronous) : asynchronous)),
  ).toEqualTypeOf<Promise<typeof synchronous | typeof asynchronous>>();
  expectTypeOf(
    lifetime.acquire<Promise<typeof synchronous>>(() => Promise.resolve(synchronous)),
  ).toEqualTypeOf<Promise<typeof synchronous>>();

  const disposablePromise = Object.assign(Promise.resolve(1), { [Symbol.dispose]() {} });
  // @ts-expect-error Acquisition owns the fulfilled value, not a disposable Promise that delivers a number.
  lifetime.acquire(() => disposablePromise);
  // @ts-expect-error Explicit factory result types must also fulfill with a Resource.
  lifetime.acquire<typeof disposablePromise>(() => disposablePromise);
  // @ts-expect-error A valid synchronous alternative cannot hide a non-Resource fulfillment branch.
  lifetime.acquire(() => (uncertain ? synchronous : disposablePromise));
  // @ts-expect-error A primitive factory result has no resource protocol.
  lifetime.acquire(() => 1);
  // @ts-expect-error A primitive Promise result has no resource protocol.
  lifetime.acquire(() => Promise.resolve(1));
}
void verifyAcquiredResourceTypes;

function verifyGenericAcquisition<Value>(lifetime: core.LifetimeContext, value: Value) {
  const resource = { value, [Symbol.dispose]() {} };
  const acquired: Promise<typeof resource> = lifetime.acquire(async () => resource);
  return acquired;
}
void verifyGenericAcquisition;

function rejectUnprovenAcquisition<ResourceType extends core.Resource>(
  lifetime: core.LifetimeContext,
  resource: ResourceType,
) {
  // @ts-expect-error A Resource subtype may itself be a Promise that fulfills with a non-Resource value.
  lifetime.acquire(() => resource);
}
void rejectUnprovenAcquisition;

const projectedError: core.ErrorSnapshot = { name: "Error", message: "release failed" };
assertType<core.UnresolvedObligation>({
  kind: "cleanup",
  id: 1,
  error: projectedError,
});
assertType<core.UnresolvedObligation>({
  kind: "shutdown",
  error: projectedError,
});
// @ts-expect-error A shutdown deadline has no ordinary registration identity.
assertType<core.UnresolvedObligation>({
  kind: "shutdown",
  id: 0,
  error: projectedError,
});
// @ts-expect-error A registered release obligation must retain its own identity.
assertType<core.UnresolvedObligation>({
  kind: "cleanup",
  error: projectedError,
});

function verifyObligationIdentity(obligation: core.UnresolvedObligation) {
  if (obligation.kind === "shutdown") {
    expectTypeOf(obligation.id).toEqualTypeOf<undefined>();
  } else {
    expectTypeOf(obligation.id).toEqualTypeOf<number>();
  }
}
void verifyObligationIdentity;

assertType<core.ErrorSnapshot>({
  name: "SuppressedError",
  message: "release failed while another error was pending",
  error: projectedError,
  suppressed: projectedError,
});
// @ts-expect-error Suppression diagnostics always retain both failures.
assertType<core.ErrorSnapshot>({ name: "Error", message: "", error: projectedError });
// @ts-expect-error The suppressed failure cannot exist without its paired primary failure.
assertType<core.ErrorSnapshot>({
  name: "Error",
  message: "",
  suppressed: projectedError,
});

function verifySuppressionPair(snapshot: core.ErrorSnapshot) {
  if (snapshot.error !== undefined) {
    expectTypeOf(snapshot.suppressed).toEqualTypeOf<core.ErrorSnapshot>();
  } else {
    expectTypeOf(snapshot.suppressed).toEqualTypeOf<undefined>();
  }
}
void verifySuppressionPair;

const installationSnapshotFields = {
  id: "owner",
  groupId: undefined,
  plugin: { name: "owner", requires: [], provides: [] },
  origin: undefined,
};
const lifetimeSnapshot: core.LifetimeSnapshot = {
  label: "owner",
  phase: "active",
  cleanups: 0,
  interrupts: 0,
  tasks: 0,
  acquisitions: 0,
  publications: 0,
  foreground: 0,
  unresolved: [],
  children: [],
};
assertType<ReadonlyArray<core.InstallationSnapshot>>([
  { ...installationSnapshotFields, status: "running", generation: 1, lifetime: lifetimeSnapshot },
  { ...installationSnapshotFields, status: "changing", generation: 1, lifetime: lifetimeSnapshot },
  { ...installationSnapshotFields, status: "changing", generation: undefined, lifetime: undefined },
  { ...installationSnapshotFields, status: "stopped", generation: undefined, lifetime: undefined },
  {
    ...installationSnapshotFields,
    status: "quarantined",
    generation: undefined,
    lifetime: undefined,
  },
]);
// @ts-expect-error Running diagnostics always project an existing Instance.
assertType<core.InstallationSnapshot>({
  ...installationSnapshotFields,
  status: "running",
  generation: undefined,
  lifetime: undefined,
});
// @ts-expect-error Generation and Lifetime must come from the same existing Instance.
assertType<core.InstallationSnapshot>({
  ...installationSnapshotFields,
  status: "changing",
  generation: 1,
  lifetime: undefined,
});
assertType<core.InstallationSnapshot>({
  ...installationSnapshotFields,
  // @ts-expect-error Pending identities are not members of the committed diagnostic collection.
  status: "pending",
  generation: undefined,
  lifetime: undefined,
});
assertType<core.InstallationSnapshot>({
  ...installationSnapshotFields,
  // @ts-expect-error Removed identities are not members of the committed diagnostic collection.
  status: "removed",
  generation: undefined,
  lifetime: undefined,
});

function verifyInstallationSnapshot(snapshot: core.InstallationSnapshot) {
  if (snapshot.status === "running") {
    expectTypeOf(snapshot.generation).toEqualTypeOf<number>();
    expectTypeOf(snapshot.lifetime).toEqualTypeOf<core.LifetimeSnapshot>();
  }
  if (snapshot.status === "stopped" || snapshot.status === "quarantined") {
    expectTypeOf(snapshot.generation).toEqualTypeOf<undefined>();
    expectTypeOf(snapshot.lifetime).toEqualTypeOf<undefined>();
  }
  if (snapshot.generation !== undefined) {
    expectTypeOf(snapshot.lifetime).toEqualTypeOf<core.LifetimeSnapshot>();
  }
}
void verifyInstallationSnapshot;

function verifyPluginAuthoring() {
  const text = contracts.service<string>("authoring/text");
  const count = contracts.service<number>("authoring/count");

  function defineLabeledPlugin<
    Requires extends core.Requirements = {},
    Provides extends core.Provisions = {},
  >(
    declaration: Pick<
      core.PluginAuthoring<void, Requires, Provides>,
      "name" | "requires" | "provides"
    > & {
      readonly setup: (
        context: core.PluginContext<NoInfer<Requires>> & { readonly label: string },
      ) => ReturnType<core.PluginAuthoring<void, Requires, NoInfer<Provides>>["setup"]>;
    },
  ): core.AnyPlugin {
    return capturePluginDeclaration({
      ...declaration,
      setup: (context: core.PluginContext<Requires>) =>
        declaration.setup({ ...context, label: "application" }),
    });
  }
  defineLabeledPlugin({
    name: "labeled",
    requires: { text },
    provides: { count },
    setup({ dependencies, label }) {
      expectTypeOf(dependencies.text).toEqualTypeOf<string>();
      expectTypeOf(label).toEqualTypeOf<string>();
      return { count: 1 };
    },
  });
  // @ts-expect-error Adapting context cannot erase a required dependency declaration.
  defineLabeledPlugin<{ text: typeof text }>({ name: "missing.requires", setup() {} });
  // @ts-expect-error Adapting context cannot erase a required provision declaration.
  defineLabeledPlugin<{}, { count: typeof count }>({
    name: "missing.provides",
    setup: () => ({ count: 1 }),
  });
  defineLabeledPlugin({
    name: "wrong.output",
    provides: { count },
    // @ts-expect-error Adapted setup still implements the original provided Service types.
    setup: () => ({ count: "wrong" }),
  });

  function rejectMissingDeclarations() {
    // @ts-expect-error A nonempty requirement contract must exist in the actual declaration.
    core.definePlugin<void, { text: typeof text }>({ name: "missing.requires", setup() {} });
    // @ts-expect-error A nonempty provision contract must exist in the actual declaration.
    core.definePlugin<void, {}, { count: typeof count }>({
      name: "missing.provides",
      setup: () => ({ count: 1 }),
    });
    core.definePlugin({
      name: "callback.requires",
      // @ts-expect-error A callback annotation cannot originate an undeclared dependency.
      setup(_context: core.PluginContext<{ text: typeof text }>) {},
    });
    core.definePlugin({
      name: "callback.provides",
      // @ts-expect-error Returning a value cannot originate an undeclared provision.
      setup: () => ({ count: 1 }),
    });
    core.definePlugin<void, {}, {}>({
      name: "explicit.empty",
      // @ts-expect-error An explicitly empty declaration cannot conceal a real provision.
      provides: { count },
      setup() {},
    });
  }
  void rejectMissingDeclarations;

  function rejectIndependentChoices(
    disjoint: { text: typeof text } | { count: typeof count },
    optionalBranch: {} | { text: typeof text },
    sameKey: { value: typeof text } | { value: typeof count },
    token: typeof text | typeof count,
    optionalKey: { text?: typeof text },
    openKeys: Readonly<Record<string, typeof text>>,
    patternedKeys: Readonly<Record<`entry.${string}`, typeof text>>,
    mixedKeys: { text: typeof text } & Readonly<Record<`entry.${string}`, typeof text>>,
  ) {
    // @ts-expect-error Disjoint branches do not mean the declaration provides nothing.
    core.definePlugin({ name: "union.disjoint", provides: disjoint, setup() {} });
    // @ts-expect-error A possible empty branch cannot authorize omitting another branch's result.
    core.definePlugin({ name: "union.empty", provides: optionalBranch, setup() {} });
    // @ts-expect-error A union result is not correlated with the chosen declaration branch.
    core.definePlugin({
      name: "union.same-key",
      provides: sameKey,
      setup: () => ({ value: "text" }),
    });
    // @ts-expect-error A token union also loses the pairing between actual Service and value.
    core.definePlugin({
      name: "union.token",
      provides: { value: token },
      setup: () => ({ value: 1 }),
    });
    // @ts-expect-error Optional authoring keys do not prove which setup result must exist.
    core.definePlugin({
      name: "keys.optional",
      provides: optionalKey,
      setup: () => ({ text: "text" }),
    });
    // @ts-expect-error An open key range cannot prove that every actual alias was returned.
    core.definePlugin({ name: "keys.open", provides: openKeys, setup: () => ({ text: "text" }) });
    // @ts-expect-error A template index signature is still an open set of aliases.
    core.definePlugin({ name: "keys.patterned", provides: patternedKeys, setup: () => ({}) });
    // @ts-expect-error One fixed alias cannot prove completeness of additional open aliases.
    core.definePlugin({ name: "keys.mixed", provides: mixedKeys, setup: () => ({ text: "text" }) });
  }
  void rejectIndependentChoices;

  function rejectStructuralBypasses() {
    // @ts-expect-error Authoring annotations have the same required declaration fields.
    assertType<core.PluginAuthoring<void, { text: typeof text }>>({
      name: "direct.requires",
      setup() {},
    });
    // @ts-expect-error A direct annotation cannot invent a provision absent at runtime.
    assertType<core.PluginAuthoring<void, {}, { text: typeof text }>>({
      name: "direct.provides",
      setup: () => ({ text: "text" }),
    });
    // @ts-expect-error A direct annotation cannot independently choose declaration and output branches.
    assertType<core.PluginAuthoring<void, {}, { text: typeof text } | { count: typeof count }>>({
      name: "direct.union",
      provides: { text },
      setup() {},
    });
  }
  void rejectStructuralBypasses;

  function rejectInventedTransformations() {
    // @ts-expect-error A string-to-number transformation requires an actual schema.
    core.definePlugin<number, {}, {}, string>({ name: "missing.schema", setup() {} });
    // @ts-expect-error Typed setup arithmetic cannot transform its runtime input by annotation.
    core.definePlugin<number, {}, { count: typeof count }, string>({
      name: "missing.schema.provider",
      provides: { count },
      setup: (_context, value) => ({ count: value + 1 }),
    });
    // @ts-expect-error Authoring annotations cannot erase the required transformation.
    assertType<core.PluginAuthoring<number, {}, {}, string>>({
      name: "direct.schema",
      setup() {},
    });
  }
  void rejectInventedTransformations;

  const parser: StandardSchemaV1<string, number> = {
    "~standard": {
      version: 1,
      vendor: "authoring",
      validate: (input) => ({ value: Number(input) }),
    },
  };
  const parsed = core.definePlugin({
    name: "valid.schema",
    configuration: parser,
    provides: { count },
    setup(_context, value) {
      expectTypeOf(value).toEqualTypeOf<number>();
      return { count: value + 1 };
    },
  });
  expectTypeOf<
    core.InstallationDeclaration<typeof parsed>["configuration"]
  >().toEqualTypeOf<string>();

  const authoring: core.PluginAuthoring<number, {}, { count: typeof count }, string> = {
    name: "valid.annotated.schema",
    configuration: parser,
    provides: { count },
    setup: (_context, value) => ({ count: value + 1 }),
  };
  const direct = core.definePlugin(authoring);
  expectTypeOf<
    core.InstallationDeclaration<typeof direct>["configuration"]
  >().toEqualTypeOf<string>();

  const schemaFree = core.definePlugin<number>({ name: "valid.schema-free", setup() {} });
  expectTypeOf<
    core.InstallationDeclaration<typeof schemaFree>["configuration"]
  >().toEqualTypeOf<number>();
  const safeInput = core.definePlugin<number, {}, {}, 42>({
    name: "valid.narrow-input",
    setup() {},
  });
  expectTypeOf<
    core.InstallationDeclaration<typeof safeInput>["configuration"]
  >().toEqualTypeOf<42>();

  function defineSelectedPlugin(useText: boolean) {
    return useText
      ? core.definePlugin({
          name: "selected.text",
          provides: { text },
          setup: () => ({ text: "text" }),
        })
      : core.definePlugin({
          name: "selected.count",
          provides: { count },
          setup: () => ({ count: 1 }),
        });
  }
  expectTypeOf<ReturnType<typeof defineSelectedPlugin>>().toExtend<core.AnyPlugin>();

  const dependent = core.definePlugin({
    name: "valid.dependencies",
    requires: { text, count: contracts.optional(count) },
    setup({ dependencies }) {
      expectTypeOf(dependencies.text).toEqualTypeOf<string>();
      expectTypeOf(dependencies.count).toEqualTypeOf<number | undefined>();
    },
  });
  core.definePlugin({ ...dependent, name: "valid.composed" });

  function captureUnknownModule(value: unknown) {
    const captured = capturePluginDeclaration(value);
    expectTypeOf(captured).toEqualTypeOf<core.AnyPlugin>();
    // @ts-expect-error Runtime validation cannot recreate erased setup parameter types.
    core.definePlugin(captured);
  }
  void captureUnknownModule;
}
void verifyPluginAuthoring;

function verifyInstallationAuthoringBoundary(unknownModule: unknown) {
  const count = contracts.service<number>("ingress/count");
  const text = contracts.service<string>("ingress/text");
  const host = core.createHost();
  const change = host.change();
  const raw = {
    name: "raw",
    provides: { count },
    setup(_context: unknown, configuration: number) {
      return { count: configuration + 1 };
    },
  };
  // @ts-expect-error A raw declaration must be captured before installation.
  change.install("raw", { plugin: raw, configuration: 42 });
  // @ts-expect-error An Installation cannot be parameterized by an uncaptured declaration.
  expectTypeOf<core.Installation<typeof raw>>();

  const checked = core.definePlugin(raw);
  expectTypeOf<
    core.InstallationDeclaration<typeof checked>["configuration"]
  >().toEqualTypeOf<number>();
  const installation = change.install("checked", { plugin: checked, configuration: 42 });
  // @ts-expect-error Configuration-only updates preserve the checked number input.
  change.configure(installation, "42");
  // @ts-expect-error Replacement input cannot be widened by an unchecked raw callback.
  change.replace(installation, { plugin: raw, configuration: "42" });
  // @ts-expect-error A raw replacement still needs authoring proof when its input happens to match.
  change.replace(installation, { plugin: raw, configuration: 42 });
  // @ts-expect-error Only a captured declaration has an installable Plugin type.
  assertType<core.Plugin<number, {}, { count: typeof count }>>(raw);
  // @ts-expect-error Widening an unchecked literal cannot manufacture a captured declaration.
  assertType<core.AnyPlugin>(raw);

  const wrongOutput = {
    name: "raw.output",
    provides: { count },
    setup: () => ({ count: "wrong" }),
  };
  // @ts-expect-error Raw provision output cannot bypass its Service's number contract.
  change.install("wrong-output", { plugin: wrongOutput });
  const wrongDependencies = {
    name: "raw.dependencies",
    requires: { value: text },
    provides: { count },
    setup({ dependencies }: core.PluginContext<{ value: typeof count }>) {
      return { count: dependencies.value + 1 };
    },
  };
  // @ts-expect-error Raw callback dependencies cannot contradict the actual requirement tokens.
  change.install("wrong-dependencies", { plugin: wrongDependencies });
  const stringSchema: StandardSchemaV1<string, string> = {
    "~standard": { version: 1, vendor: "ingress", validate: () => ({ value: "42" }) },
  };
  const wrongSchemaOutput = { ...raw, configuration: stringSchema };
  // @ts-expect-error Raw setup cannot replace the schema output's string contract with number.
  change.install("wrong-schema-output", { plugin: wrongSchemaOutput, configuration: "42" });

  const partlyErased = {
    name: "partly-erased",
    provides: { count },
    setup(_context: never, _configuration: never) {
      return { count: "wrong" };
    },
  };
  // @ts-expect-error Never parameters alone do not erase still-known provision and output contracts.
  change.install("partly-erased", { plugin: partlyErased });
  const undeclaredDependencies = {
    name: "raw.method",
    setup(_context: core.PluginContext<{ text: typeof text }>, _configuration: unknown) {},
  };
  // @ts-expect-error Method bivariance cannot disguise a known callback as erased AnyPlugin.
  change.install("undeclared", { plugin: undeclaredDependencies });

  const base = core.definePlugin({
    name: "base",
    provides: { count },
    setup: () => ({ count: 1 }),
  });
  const expanded = { ...base, provides: { ...base.provides, text } };
  // @ts-expect-error Direct installation uses the same closed declaration contract.
  change.install("expanded", { plugin: expanded });
  const baseInstallation = change.install("base", { plugin: base });
  // @ts-expect-error Replacement must check its actual declaration rather than erase new provision keys.
  change.replace(baseInstallation, { plugin: expanded });
  // @ts-expect-error A replacement requires a Plugin even when its configuration is explicit.
  change.replace(baseInstallation, { configuration: undefined });
  const replacedSetup = { ...base, setup: () => ({ count: "wrong" }) };
  // @ts-expect-error Spreading a checked declaration cannot prove a different setup result.
  change.install("wrong-setup", { plugin: replacedSetup });
  function rejectMissingSchema(
    declaration: Omit<core.Plugin<number, {}, { count: typeof count }, string>, "configuration">,
  ) {
    // @ts-expect-error Omit cannot retain a transformation proof while removing its schema.
    change.install("missing-schema", { plugin: declaration, configuration: "42" });
  }
  void rejectMissingSchema;

  const recomposed = core.definePlugin({
    ...expanded,
    setup: () => ({ count: 1, text: "text" }),
  });
  change.install("recomposed", { plugin: recomposed });
  const renamed = { ...base, name: "renamed" };
  // @ts-expect-error A spread constructs a new declaration, including a rename.
  change.install("unchecked-rename", { plugin: renamed });
  change.install("renamed", { plugin: core.definePlugin(renamed) });
  const captured = capturePluginDeclaration(unknownModule);
  const dynamic = change.install("dynamic", {
    plugin: captured,
    configuration: { external: true },
  });
  change.replace(dynamic, { plugin: captured, configuration: undefined });
  change.install("captured", { plugin: captured });
}
void verifyInstallationAuthoringBoundary;

function verifyFrozenOutputMembers(
  host: core.Host,
  change: core.ChangeSet,
  contributions: core.ContributionView<string>,
  retained: core.RetainedContributions<string>,
  events: core.EventOperations,
  contributing: core.ContributionOperations,
  replacement: never,
) {
  // @ts-expect-error Host operations belong to a frozen facade.
  host.use = replacement;
  // @ts-expect-error All service borrows belong to the frozen Host.
  host.useSync = replacement;
  // @ts-expect-error ChangeSet operations belong to a frozen draft handle.
  change.install = replacement;
  // @ts-expect-error Snapshot reads belong to a frozen view.
  host.diagnostics.get = replacement;
  // @ts-expect-error Contribution borrows belong to a frozen view.
  contributions.retain = replacement;
  const row = retained.get()[0]!;
  expectTypeOf(row.entry).toEqualTypeOf<core.ContributionEntry>();
  // @ts-expect-error A retained row exposes the publication as a single immutable entry.
  row.entry = replacement;
  // @ts-expect-error A selection row cannot double as a contribution address.
  contributions.retain(row);
  // @ts-expect-error The consumer must choose the publication's entry to read its key.
  void row.key;
  // @ts-expect-error Retained readers are frozen handles.
  retained.get = replacement;
  // @ts-expect-error Plugin event operations are a frozen scope.
  events.emit = replacement;
  // @ts-expect-error Plugin contribution operations are a frozen scope.
  contributing.add = replacement;
}
void verifyFrozenOutputMembers;

function verifyDependencyVisitors() {
  // @ts-expect-error Dependency traversal must finish each visitor before opening the next edge.
  walkDependencies([0], () => [], { enter: async () => {} });
}
void verifyDependencyVisitors;
