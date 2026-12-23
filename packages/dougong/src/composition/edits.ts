import {
  capturePlugin,
  type AnyPlugin,
  type CapturedPlugin,
  type ConfigurationInput,
} from '../plugin/plugin.js';
import { captureData } from './data.js';

export type InstallationDeclaration<P extends AnyPlugin = AnyPlugin> = {
  readonly plugin: P;
  // Where the Plugin comes from, for example a package revision. Diagnostics show it to everyone.
  readonly origin?: unknown;
} & (undefined extends ConfigurationInput<P>
  ? { readonly configuration?: ConfigurationInput<P> }
  : { readonly configuration: ConfigurationInput<P> });

// What is installed under one id. Edits, plans and commits share it, so nothing can change it.
export interface Declaration {
  readonly plugin: CapturedPlugin;
  readonly origin: unknown;
  // The input until a plan has validated it.
  readonly configuration: unknown;
}

// In the order of installation. Replacing a declaration keeps its place.
export type Declarations = ReadonlyMap<string, Declaration>;

// One step of a change. A plan takes a list of them, applies them in order and commits them together.
export type Edit = { readonly id: string } & (
  | { readonly kind: 'install'; readonly declaration: Declaration }
  | { readonly kind: 'replace'; readonly declaration: Declaration }
  | { readonly kind: 'configure'; readonly configuration: unknown }
  | { readonly kind: 'remove' }
);

export function install<P extends AnyPlugin>(
  id: string,
  declaration: InstallationDeclaration<P>,
): Edit {
  return { kind: 'install', id, declaration: capture(declaration) };
}

// Exchanges the whole declaration of an Installation, which keeps its id and its place.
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
