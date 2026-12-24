import { captureCloneable, capturePlainData, type PlainData } from '../data.js';
import {
  capturePlugin,
  type AnyPlugin,
  type CapturedPlugin,
  type ConfigurationInput,
} from '../plugin/plugin.js';

declare const madeByCore: unique symbol;

/**
 * Every execution gets a copy of the configuration. It can contain primitives (but no symbols),
 * arrays, objects, maps, sets, dates, regular expressions, errors and binary data. Anything else,
 * such as a function, shared memory or a `Blob`, belongs in a Service. The origin is shown to
 * everyone, so it is data that nobody can change.
 */
export type InstallationDeclaration<P extends AnyPlugin = AnyPlugin> = {
  readonly plugin: P;
  /** Where the Plugin comes from. Plans and diagnostics show it. */
  readonly origin?: PlainData;
} & (undefined extends ConfigurationInput<P>
  ? { readonly configuration?: ConfigurationInput<P> }
  : { readonly configuration: ConfigurationInput<P> });

export interface Declaration {
  readonly plugin: CapturedPlugin;
  readonly origin: PlainData;
  readonly copyConfiguration: () => unknown;
}

export type Declarations = ReadonlyMap<string, Declaration>;

type Step = { readonly id: string } & (
  | { readonly kind: 'install'; readonly declaration: Declaration }
  | { readonly kind: 'replace'; readonly declaration: Declaration }
  | { readonly kind: 'configure'; readonly copyConfiguration: () => unknown }
  | { readonly kind: 'remove' }
);

/**
 * One step of a change, as it was declared. Only `install`, `replace`, `configure` and `remove` make
 * one. A Host refuses any other object, even a copy of an Edit.
 */
export type Edit = Step & { readonly [madeByCore]: true };

const edits = new WeakSet<object>();

/** Records the declaration as it is now. Changing its objects afterwards has no effect. */
export function install<P extends AnyPlugin>(
  id: string,
  declaration: InstallationDeclaration<P>,
): Edit {
  return make({ kind: 'install', id, declaration: capture(declaration) });
}

/** Exchanges the whole declaration, not only the Plugin. The Installation keeps its position. */
export function replace<P extends AnyPlugin>(
  id: string,
  declaration: InstallationDeclaration<P>,
): Edit {
  return make({ kind: 'replace', id, declaration: capture(declaration) });
}

export function configure(id: string, configuration: unknown): Edit {
  return make({ kind: 'configure', id, copyConfiguration: captureCloneable(configuration) });
}

export function remove(id: string): Edit {
  return make({ kind: 'remove', id });
}

export function captureEdits(given: readonly Edit[]): readonly Edit[] {
  const captured = [...given];
  const foreign = captured.findIndex((edit) => !edits.has(edit));
  if (foreign >= 0)
    throw new TypeError(
      `Edit ${foreign} was not made by install, replace, configure or remove of this copy of dougong`,
    );
  return captured;
}

function make(step: Step): Edit {
  edits.add(Object.freeze(step));
  return step as Edit;
}

function capture({ plugin, origin, configuration }: InstallationDeclaration): Declaration {
  return Object.freeze({
    plugin: capturePlugin(plugin),
    origin: capturePlainData(origin, 'origin'),
    copyConfiguration: captureCloneable(configuration),
  });
}
