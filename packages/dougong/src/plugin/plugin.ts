import type { StandardSchemaV1 } from '@standard-schema/spec';
import type { Provision, Requirement, Service } from '../contracts.js';
import { DougongError } from '../errors.js';
import type { PluginContext, Requirements } from './context.js';

export type Provisions = Readonly<Record<string, Provision>>;

export type ProvidedServices<P extends Provisions> = {
  readonly [Alias in keyof P]: P[Alias] extends Service<infer Value> ? Value : never;
};

export interface Plugin<
  Configuration = void,
  R extends Requirements = {},
  P extends Provisions = {},
  Input = Configuration,
> {
  readonly name: string;
  /** Validates and transforms the configuration when a change is planned. */
  readonly configuration?: StandardSchemaV1<Input, Configuration>;
  readonly requires?: R;
  readonly provides?: P;
  /** Every start receives its own copy of the configuration. */
  readonly setup: (
    context: PluginContext<NoInfer<R>>,
    configuration: Configuration,
  ) => SetupResult<NoInfer<P>> | PromiseLike<SetupResult<NoInfer<P>>>;
}

type SetupResult<P extends Provisions> = {} extends P ? void : ProvidedServices<P>;

export interface AnyPlugin {
  readonly name: string;
  readonly configuration?: StandardSchemaV1;
  readonly requires?: Requirements;
  readonly provides?: Provisions;
  readonly setup: (context: never, configuration: never) => unknown;
}

export type ConfigurationInput<P extends AnyPlugin> =
  P extends Plugin<infer _Configuration, infer _R, infer _P, infer Input> ? Input : unknown;

/** Infers the types of a declaration and returns it unchanged. `install` and `replace` check it. */
export function definePlugin<
  Configuration = void,
  R extends Requirements = {},
  P extends Provisions = {},
  Input = Configuration,
>(plugin: Plugin<Configuration, R, P, Input>): Plugin<Configuration, R, P, Input> {
  return plugin;
}

export interface CapturedPlugin {
  readonly name: string;
  readonly validate: StandardSchemaV1.Props['validate'] | undefined;
  readonly requires: readonly DeclaredContract[];
  readonly provides: readonly DeclaredContract[];
  readonly setup: AnyPlugin['setup'];
}

export interface DeclaredContract {
  readonly alias: string;
  readonly kind: Requirement['kind'];
  readonly id: string;
}

export function assertPlugin(value: unknown): asserts value is AnyPlugin {
  capturePlugin(value);
}

export function capturePlugin(value: unknown): CapturedPlugin {
  const plugin = (value ?? {}) as Partial<AnyPlugin>;
  const { name, configuration: schema, requires, provides, setup } = plugin;
  if (typeof name !== 'string' || !name) throw invalid('A Plugin needs a name');
  if (typeof setup !== 'function') throw invalid(`Plugin '${name}' has no setup function`);
  const standard = schema?.['~standard'];
  if (schema && typeof standard?.validate !== 'function')
    throw invalid(`The configuration of Plugin '${name}' is not a Standard Schema`);
  return Object.freeze({
    name,
    validate: standard?.validate.bind(standard),
    requires: captureContracts(name, requires, ['service', 'optional', 'extensionPoint']),
    provides: captureContracts(name, provides, ['service']),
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
