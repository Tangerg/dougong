import type { StandardJSONSchemaV1, StandardSchemaV1 } from '@standard-schema/spec';
import {
  contractKindName,
  contractId,
  readRequirement,
  type TokenAddress,
  type ContractKind,
  type ExtensionPoint,
  type OptionalService,
  type Requirement,
  type Service,
  type ServiceIdentity,
} from '../contracts/contracts.js';
import type { ContributionView } from '../contributions/contribution-view.js';
import type { ContributionOperations } from '../contributions/contribution-registry.js';
import type { LifetimeContext } from '../lifetime/lifetime.js';
import type { Logger } from '../observation/logger.js';
import type { EventOperations } from '../events/event-hub.js';
import type { Awaitable } from '../lifetime/resource.js';
import {
  capturePlainRecord,
  copyPlainRecord,
  recordFields,
  type ReadonlyConfiguration,
} from '../primitives/data-capture.js';
import { assertTrimmedText } from '../primitives/text.js';

export type Requirements = Readonly<Record<string, Requirement>>;

export type Provisions = Readonly<Record<string, ServiceIdentity>>;

type ServiceValue<T> = T extends Service<infer Value> ? Value : never;

export type ResolvedRequirement<T> =
  T extends OptionalService<infer Value>
    ? Value | undefined
    : T extends Service<infer Value>
      ? Value
      : T extends ExtensionPoint<infer Value>
        ? ContributionView<Value>
        : never;

export type ResolvedRequirements<T extends Requirements> = {
  readonly [Key in keyof T]: ResolvedRequirement<T[Key]>;
};

export type ProvidedServices<T extends Provisions> = {
  readonly [Key in keyof T]: ServiceValue<T[Key]>;
};

type EmptyContracts = Readonly<Record<PropertyKey, never>>;
type SetupOutput<T extends Provisions> = T extends EmptyContracts ? void : ProvidedServices<T>;

interface PluginSchema<Input, Output> extends StandardSchemaV1<Input, Output> {
  readonly '~standard': StandardSchemaV1.Props<Input, Output> & {
    readonly jsonSchema?: StandardJSONSchemaV1.Converter;
  };
}

export interface InstanceMetadata {
  readonly hostName: string;
  readonly installationId: string;
  readonly pluginName: string;
  readonly generation: number;
  readonly groupId: string | undefined;
}

export interface PluginContext<T extends Requirements = Requirements> {
  readonly dependencies: ResolvedRequirements<T>;
  readonly lifetime: LifetimeContext;
  readonly events: EventOperations;
  readonly contributions: ContributionOperations;
  readonly metadata: InstanceMetadata;
  readonly logger: Logger;
}

// TypeScript drops protected members on object spread. A composed declaration goes back through its factory.
declare abstract class PluginProof<Signature> {
  protected readonly signature: Signature;
}

type IsUnion<Value, Whole = Value> = Value extends unknown
  ? [Whole] extends [Value]
    ? false
    : true
  : never;

type HasOpenKey<Declaration> = true extends {
  [Key in keyof Declaration]-?: {} extends Record<Key, unknown> ? true : false;
}[keyof Declaration]
  ? true
  : false;

type ContractFields<Name extends string, Declaration> =
  true extends IsUnion<Declaration>
    ? never
    : Declaration extends EmptyContracts
      ? { readonly [Field in Name]?: EmptyContracts }
      : true extends HasOpenKey<Declaration>
        ? never
        : Exclude<keyof Declaration, string> extends never
          ? Declaration extends Required<Declaration>
            ? { readonly [Field in Name]: Declaration }
            : never
          : never;

const reservedProvisionAlias = 'then';

type ProvisionValues<Declaration extends Provisions> = true extends {
  [Key in keyof Declaration]-?: Key extends typeof reservedProvisionAlias
    ? true
    : IsUnion<Declaration[Key]>;
}[keyof Declaration]
  ? never
  : unknown;

// Without a schema, captured input is delivered directly; distinct type parameters cannot invent a transformation.
type ConfigurationDeclaration<Input, Output> = [Input] extends [Output]
  ? { readonly configuration?: PluginSchema<Input, Output> }
  : { readonly configuration: PluginSchema<Input, Output> };

export type PluginAuthoring<
  Configuration = void,
  Requires extends Requirements = {},
  Provides extends Provisions = {},
  ConfigurationInput = Configuration,
> = {
  readonly name: string;
  readonly configuration?: PluginSchema<ConfigurationInput, Configuration>;
  readonly requires?: Requires;
  readonly provides?: Provides;
  readonly setup: (
    context: PluginContext<NoInfer<Requires>>,
    configuration: ReadonlyConfiguration<Configuration>,
  ) => Awaitable<SetupOutput<NoInfer<Provides>>>;
} & ConfigurationDeclaration<ConfigurationInput, Configuration>
  & ContractFields<'requires', Requires>
  & ContractFields<'provides', Provides>
  & ProvisionValues<Provides>;

export type Plugin<
  Configuration = void,
  Requires extends Requirements = {},
  Provides extends Provisions = {},
  ConfigurationInput = Configuration,
> = PluginAuthoring<Configuration, Requires, Provides, ConfigurationInput>
  & PluginProof<(input: ConfigurationInput) => ConfigurationInput>;

// The runtime boundary has no erased authoring guarantees; setup remains uncallable until Core resolves its environment.
export interface AnyPlugin extends PluginProof<unknown> {
  readonly name: string;
  readonly configuration?: unknown;
  readonly requires?: Requirements;
  readonly provides?: Provisions;
  readonly setup: (context: never, configuration: never) => unknown;
}

export type PluginConfigurationInput<Declaration extends AnyPlugin> =
  Declaration extends PluginProof<(input: infer Input) => unknown> ? Input : unknown;

export type InstanceContext = Omit<PluginContext<{}>, 'dependencies'> & {
  readonly dependencies: Readonly<Record<string, unknown>>;
};

export interface PluginContractDescriptor {
  readonly name: string;
  readonly requires: ReadonlyArray<
    { readonly alias: string; readonly id: string } & (
      | { readonly kind: 'service'; readonly optional: boolean }
      | { readonly kind: 'extensionPoint'; readonly optional: false }
    )
  >;
  readonly provides: ReadonlyArray<{ readonly alias: string; readonly id: string }>;
}

export interface CapturedPlugin {
  readonly contracts: PluginContractDescriptor;
  readonly serviceRequirements: ReadonlyArray<
    Pick<PluginContractDescriptor['requires'][number], 'id' | 'optional'>
  >;
  // Everything that decides Service bindings. Replacing a Plugin with an equal key keeps the graph.
  readonly bindingKey: string;
  readonly configuration: PluginSchema<unknown, unknown>['~standard'] | undefined;
  readonly setup: (
    context: InstanceContext,
    configuration: unknown,
  ) => Awaitable<void | Readonly<Record<string, unknown>>>;
}

const pluginFields = recordFields<AnyPlugin>()(
  'name',
  'configuration',
  'requires',
  'provides',
  'setup',
);

interface PluginContractDeclaration {
  readonly alias: string;
  readonly role: 'requirement' | 'provision';
}

// NoInfer prevents a caller annotation from widening the inferred setup contract.
export function definePlugin<
  Configuration = void,
  Requires extends Requirements = {},
  Provides extends Provisions = {},
  ConfigurationInput = Configuration,
>(
  plugin: PluginAuthoring<Configuration, Requires, Provides, ConfigurationInput>,
): NoInfer<Plugin<Configuration, Requires, Provides, ConfigurationInput>> {
  return capturePluginDeclaration(plugin) as unknown as Plugin<
    Configuration,
    Requires,
    Provides,
    ConfigurationInput
  >;
}

// Freezing alone does not prove a declaration was validated by this copy of Core.
const capturedPlugins = new WeakMap<object, CapturedPlugin>();

export function requireCapturedPlugin(plugin: unknown): CapturedPlugin {
  const captured = capturedPlugins.get(plugin as object);
  if (captured) return captured;
  throw new TypeError('Expected a Plugin captured by definePlugin or capturePluginDeclaration');
}

function isService(requirement: PluginContractDescriptor['requires'][number]) {
  return requirement.kind === 'service';
}

export function capturePluginDeclaration(plugin: unknown): AnyPlugin {
  if (capturedPlugins.has(plugin as object)) return plugin as AnyPlugin;
  const declaration = capturePlainRecord(plugin, 'Plugin declaration', { fields: pluginFields });
  const {
    name,
    configuration,
    setup,
    requires: required = {},
    provides: provided = {},
  } = declaration;
  assertTrimmedText(name, 'Plugin name');
  if (typeof setup !== 'function') throw new TypeError(`Plugin '${name}' must define setup()`);
  const capturedSchema =
    configuration === undefined ? undefined : captureSchema(configuration, name);
  // Snapshot both tables before reading tokens. Descriptors follow the owned records' key order.
  const declaredRequirements = copyPlainRecord(required, `Plugin '${name}' requires`);
  const declaredProvisions = copyPlainRecord(provided, `Plugin '${name}' provides`);
  const contracts = new PluginContracts(name);
  const requires = contracts.captureRequirements(declaredRequirements);
  const provides = contracts.captureProvisions(declaredProvisions);

  const authored = Object.freeze({
    name,
    ...(capturedSchema === undefined ? {} : { configuration: capturedSchema }),
    requires,
    provides,
    setup,
  });
  const requirements = Object.freeze(contracts.requirements);
  const serviceRequirements = Object.freeze(requirements.filter(isService));
  capturedPlugins.set(authored, {
    contracts: Object.freeze({
      name,
      requires: requirements,
      provides: Object.freeze(contracts.provisions),
    }),
    serviceRequirements,
    bindingKey: JSON.stringify([
      contracts.provisions.map(({ id }) => id),
      serviceRequirements.map(({ id, optional }) => [id, optional]),
    ]),
    configuration: capturedSchema?.['~standard'],
    setup: setup as CapturedPlugin['setup'],
  });
  return authored as AnyPlugin;
}

// Reusing a captured schema when composing Plugins also preserves the original method receivers.
const capturedSchemas = new WeakSet<object>();

function captureSchema(value: unknown, name: string): PluginSchema<unknown, unknown> {
  type Schema = PluginSchema<unknown, unknown>;
  if (capturedSchemas.has(value as object)) return value as Schema;
  const standard = (value as { readonly '~standard'?: Partial<Schema['~standard']> } | null)?.[
    '~standard'
  ];
  const { version, vendor, validate } = standard ?? {};
  if (version !== 1 || typeof vendor !== 'string' || typeof validate !== 'function')
    throw new TypeError(`Plugin '${name}' configuration must implement Standard Schema V1`);

  const converter = standard?.jsonSchema;
  let jsonSchema: StandardJSONSchemaV1.Converter | undefined;
  if (converter !== undefined) {
    const input = converter?.input;
    const output = converter?.output;
    if (typeof input !== 'function' || typeof output !== 'function')
      throw new TypeError(
        `Plugin '${name}' jsonSchema must implement Standard JSON Schema input/output exporters`,
      );
    jsonSchema = Object.freeze({
      input: bindSchemaMethod(input, converter),
      output: bindSchemaMethod(output, converter),
    });
  }
  const schema = Object.freeze({
    '~standard': Object.freeze({
      version,
      vendor,
      validate: bindSchemaMethod(validate, standard),
      ...(jsonSchema && { jsonSchema }),
    }),
  });
  capturedSchemas.add(schema);
  return schema;
}

function bindSchemaMethod<Parameters extends unknown[], Result>(
  method: (...parameters: Parameters) => Result,
  receiver: unknown,
): (...parameters: Parameters) => Result {
  return (...parameters) => Reflect.apply(method, receiver, parameters);
}

class PluginContracts {
  readonly #pluginName: string;
  // A Contract is identified by its kind and id together; each kind is a separate namespace.
  readonly #declarations = new Map<string, PluginContractDeclaration>();
  readonly requirements: PluginContractDescriptor['requires'][number][] = [];
  readonly provisions: PluginContractDescriptor['provides'][number][] = [];

  constructor(pluginName: string) {
    this.#pluginName = pluginName;
  }

  captureRequirements(requires: Record<string, unknown>): Requirements {
    for (const alias in requires) {
      assertTrimmedText(alias, 'Plugin requirement alias');
      const requirement = readRequirement(
        requires[alias],
        `Plugin requirement '${alias}' must be a Service or ExtensionPoint`,
      );
      const { id, kind } = requirement;
      const descriptor =
        kind === 'extensionPoint'
          ? ({ alias, id, kind, optional: false } as const)
          : ({ alias, id, kind: 'service', optional: kind === 'optional' } as const);
      this.#remember('requirement', alias, descriptor);
      this.requirements.push(Object.freeze(descriptor));
      requires[alias] = Object.freeze(requirement);
    }
    return Object.freeze(requires) as Requirements;
  }

  captureProvisions(provides: Record<string, unknown>): Provisions {
    for (const alias in provides) {
      assertTrimmedText(alias, 'Plugin provision alias');
      if (alias === reservedProvisionAlias) {
        throw new TypeError(
          `Plugin provision alias '${alias}' conflicts with the Promise protocol`,
        );
      }
      const provision = Object.freeze({
        kind: 'service',
        id: contractId(provides[alias], 'service', `Plugin provision '${alias}' must be a Service`),
      } satisfies TokenAddress<'service'>);
      this.#remember('provision', alias, provision);
      this.provisions.push(Object.freeze({ alias, id: provision.id }));
      provides[alias] = provision;
    }
    return Object.freeze(provides) as Provisions;
  }

  #remember(
    role: PluginContractDeclaration['role'],
    alias: string,
    contract: TokenAddress<ContractKind>,
  ) {
    const key = `${contract.kind} ${contract.id}`;
    const previous = this.#declarations.get(key);
    if (!previous) {
      this.#declarations.set(key, { alias, role });
      return;
    }
    const label = contractKindName(contract.kind);
    if (previous.role !== role) {
      throw new TypeError(
        `Plugin '${this.#pluginName}' cannot both require and provide ${label} '${contract.id}'`,
      );
    }
    throw new TypeError(
      `Plugin '${this.#pluginName}' ${role} aliases '${previous.alias}' and '${alias}' reference the same ${label} '${contract.id}'`,
    );
  }
}
