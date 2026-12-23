import type { StandardSchemaV1 } from '@standard-schema/spec';
import type { Provision, Service } from '../contracts.js';
import { DougongError } from '../errors.js';
import type { PluginContext, Requirements } from './context.js';

export type Provisions = Readonly<Record<string, Provision>>;

export type ProvidedServices<P extends Provisions> = {
  readonly [Alias in keyof P]: P[Alias] extends Service<infer Value> ? Value : never;
};

// The configuration is data. A schema can validate and transform it before the setup receives its
// own copy.
export interface Plugin<
  Configuration = void,
  R extends Requirements = {},
  P extends Provisions = {},
  Input = Configuration,
> {
  readonly name: string;
  readonly configuration?: StandardSchemaV1<Input, Configuration>;
  readonly requires?: R;
  readonly provides?: P;
  readonly setup: (
    context: PluginContext<NoInfer<R>>,
    configuration: Configuration,
  ) => SetupResult<NoInfer<P>> | PromiseLike<SetupResult<NoInfer<P>>>;
}

type SetupResult<P extends Provisions> = {} extends P ? void : ProvidedServices<P>;

// Any Plugin, whatever it requires, provides and accepts. Only its Instance can call the setup.
export interface AnyPlugin {
  readonly name: string;
  readonly configuration?: StandardSchemaV1;
  readonly requires?: Requirements;
  readonly provides?: Provisions;
  readonly setup: (context: never, configuration: never) => unknown;
}

export type ConfigurationInput<P extends AnyPlugin> =
  P extends Plugin<infer _Configuration, infer _R, infer _P, infer Input> ? Input : unknown;

// Declares a Plugin with inferred types. It is checked when it is installed.
export function definePlugin<
  Configuration = void,
  R extends Requirements = {},
  P extends Provisions = {},
  Input = Configuration,
>(plugin: Plugin<Configuration, R, P, Input>): Plugin<Configuration, R, P, Input> {
  return plugin;
}

// A Plugin can come from a module that was loaded at run time, so its types prove nothing.
export function assertPlugin(value: unknown): asserts value is AnyPlugin {
  const plugin = value as Partial<AnyPlugin> | null | undefined;
  const name = plugin?.name;
  if (typeof name !== 'string' || !name) throw invalid('A Plugin needs a name');
  if (typeof plugin?.setup !== 'function') throw invalid(`Plugin '${name}' has no setup function`);
  if (plugin.configuration && typeof plugin.configuration['~standard']?.validate !== 'function')
    throw invalid(`The configuration of Plugin '${name}' is not a Standard Schema`);
  assertContracts(name, plugin.requires, ['service', 'optional', 'extensionPoint']);
  assertContracts(name, plugin.provides, ['service']);
}

function assertContracts(
  plugin: string,
  contracts: Requirements | undefined,
  kinds: readonly string[],
) {
  for (const [alias, contract] of Object.entries(contracts ?? {}))
    if (typeof contract?.id !== 'string' || !kinds.includes(contract.kind))
      throw invalid(`'${alias}' of Plugin '${plugin}' is not a ${kinds.join(' or ')}`);
}

function invalid(message: string) {
  return new DougongError('PLUGIN_INVALID', message);
}
