import {
  capturePlugin,
  type AnyPlugin,
  type CapturedPlugin,
  type ConfigurationInput,
} from '../plugin/plugin.js';
import { captureData } from './data.js';

/** The configuration and the origin are data that `structuredClone` can copy. */
export type InstallationDeclaration<P extends AnyPlugin = AnyPlugin> = {
  readonly plugin: P;
  /** Where the Plugin comes from. The diagnostics show it. */
  readonly origin?: unknown;
} & (undefined extends ConfigurationInput<P>
  ? { readonly configuration?: ConfigurationInput<P> }
  : { readonly configuration: ConfigurationInput<P> });

export interface Declaration {
  readonly plugin: CapturedPlugin;
  readonly origin: unknown;
  readonly configuration: unknown;
}

export type Declarations = ReadonlyMap<string, Declaration>;

export type Edit = { readonly id: string } & (
  | { readonly kind: 'install'; readonly declaration: Declaration }
  | { readonly kind: 'replace'; readonly declaration: Declaration }
  | { readonly kind: 'configure'; readonly configuration: unknown }
  | { readonly kind: 'remove' }
);

/** Records the declaration as it is now. Changing its objects afterwards has no effect. */
export function install<P extends AnyPlugin>(
  id: string,
  declaration: InstallationDeclaration<P>,
): Edit {
  return { kind: 'install', id, declaration: capture(declaration) };
}

/** Exchanges the whole declaration, not only the Plugin. The Installation keeps its position. */
export function replace<P extends AnyPlugin>(
  id: string,
  declaration: InstallationDeclaration<P>,
): Edit {
  return { kind: 'replace', id, declaration: capture(declaration) };
}

export function configure(id: string, configuration: unknown): Edit {
  return { kind: 'configure', id, configuration: captureData(configuration) };
}

export function remove(id: string): Edit {
  return { kind: 'remove', id };
}

function capture({ plugin, origin, configuration }: InstallationDeclaration): Declaration {
  return Object.freeze({
    plugin: capturePlugin(plugin),
    origin: captureData(origin),
    configuration: captureData(configuration),
  });
}
