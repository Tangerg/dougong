import type { StandardSchemaV1 } from '@standard-schema/spec';
import type { Provision, Requirement, Service } from '../contracts.js';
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

// What Core reads of a Plugin, exactly once. Changing the declared object later has no effect.
export interface CapturedPlugin {
  readonly name: string;
  readonly schema: StandardSchemaV1 | undefined;
  readonly requires: readonly DeclaredContract[];
  readonly provides: readonly DeclaredContract[];
  readonly setup: AnyPlugin['setup'];
}

// A Contract and the name that the Plugin has given it.
export interface DeclaredContract {
  readonly alias: string;
  readonly kind: Requirement['kind'];
  readonly id: string;
}

// Checks a Plugin where it arrives, for example right after its module was loaded.
export function assertPlugin(value: unknown): asserts value is AnyPlugin {
  capturePlugin(value);
}

// A Plugin can come from a module that was loaded at run time, so its types prove nothing.
export function capturePlugin(value: unknown): CapturedPlugin {
  const plugin = (value ?? {}) as Partial<AnyPlugin>;
  const { name, configuration: schema, requires, provides, setup } = plugin;
  if (typeof name !== 'string' || !name) throw invalid('A Plugin needs a name');
  if (typeof setup !== 'function') throw invalid(`Plugin '${name}' has no setup function`);
  if (schema && typeof schema['~standard']?.validate !== 'function')
    throw invalid(`The configuration of Plugin '${name}' is not a Standard Schema`);
  return Object.freeze({
    name,
    schema,
    requires: captureContracts(name, requires, ['service', 'optional', 'extensionPoint']),
    provides: captureContracts(name, provides, ['service']),
    // A Plugin can be an object whose setup uses `this`.
    setup: setup.bind(plugin),
  });
}

function captureContracts(
  plugin: string,
  contracts: Requirements | undefined,
  kinds: ReadonlyArray<Requirement['kind']>,
): readonly DeclaredContract[] {
  const captured = Object.entries(contracts ?? {}).map(([alias, contract]) => {
    if (typeof contract?.id !== 'string' || !kinds.includes(contract.kind))
      throw invalid(`'${alias}' of Plugin '${plugin}' is not a ${kinds.join(' or ')}`);
    return Object.freeze({ alias, kind: contract.kind, id: contract.id });
  });
  return Object.freeze(captured);
}

function invalid(message: string) {
  return new DougongError('PLUGIN_INVALID', message);
}
