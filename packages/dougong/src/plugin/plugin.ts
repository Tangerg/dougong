import type { StandardSchemaV1 } from '@standard-schema/spec';
import type { Provision, Requirement, Service } from '../contracts.js';
import { isPlainObject } from '../data.js';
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
  readonly configuration?: StandardSchemaV1 | undefined;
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

export interface CapturedPlugin extends AnyPlugin {
  readonly requires: Requirements;
  readonly provides: Provisions;
}

/**
 * Reads a declaration that was loaded, checks it and returns a frozen copy. Install the copy, because
 * the value itself can change. Throws `PLUGIN_INVALID` if the value does not declare a Plugin.
 */
export function capturePlugin(value: unknown): CapturedPlugin {
  const plugin = (value ?? {}) as Partial<AnyPlugin>;
  const { name, configuration, requires = {}, provides = {}, setup } = plugin;
  if (typeof name !== 'string' || !name) throw invalid('A Plugin needs a name');
  if (typeof setup !== 'function') throw invalid(`Plugin '${name}' has no setup function`);
  const kinds = ['service', 'optional', 'extensionPoint'] as const;
  return Object.freeze({
    name,
    configuration: captureSchema(name, configuration),
    requires: captureContracts(`'requires' of Plugin '${name}'`, requires, kinds),
    provides: captureContracts(`'provides' of Plugin '${name}'`, provides, ['service']),
    setup: setup.bind(plugin),
  });
}

function captureSchema(name: string, schema: StandardSchemaV1 | undefined) {
  if (schema === undefined) return undefined;
  const standard = (schema?.['~standard'] ?? {}) as StandardSchemaV1.Props;
  const { version, vendor, validate } = standard;
  if (typeof validate !== 'function')
    throw invalid(`The configuration of Plugin '${name}' is not a Standard Schema`);
  const props = Object.freeze({ version, vendor, validate: validate.bind(standard) });
  return Object.freeze({ '~standard': props });
}

function captureContracts<Kind extends Requirement['kind']>(
  field: string,
  contracts: Requirements,
  kinds: readonly Kind[],
): Readonly<Record<string, { readonly kind: Kind; readonly id: string }>> {
  if (!isPlainObject(contracts)) throw invalid(`${field} is not a plain object`);
  const captured = Object.entries(contracts).map(([alias, contract]) => {
    const { kind, id } = (contract ?? {}) as { readonly kind?: Kind; readonly id?: unknown };
    if (typeof id !== 'string' || !kind || !kinds.includes(kind))
      throw invalid(`'${alias}' in ${field} is not a ${kinds.join(' or ')}`);
    return [alias, Object.freeze({ kind, id })] as const;
  });
  return Object.freeze(Object.fromEntries(captured));
}

function invalid(message: string) {
  return new DougongError('PLUGIN_INVALID', message);
}
