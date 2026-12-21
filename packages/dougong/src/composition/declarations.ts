import type { AnyPlugin, PluginConfigurationInput } from './plugin.js';
import type { ConfigurationValue } from '../primitives/data-capture.js';

export type InstallationOrigin = Readonly<Record<string, ConfigurationValue>>;
export type InstallationState =
  'pending' | 'stopped' | 'running' | 'changing' | 'removed' | 'quarantined';

// Protected members survive declaration emit, preserve input invariance and are lost on spread.
export declare abstract class Installation<Declaration extends AnyPlugin = AnyPlugin> {
  protected readonly declaration: (declaration: Declaration) => Declaration;
  readonly id: string;
  readonly groupId: string | undefined;
  get status(): InstallationState;
  get origin(): InstallationOrigin | undefined;
}

export declare abstract class Group {
  protected readonly groupIdentity: void;
  readonly id: string;
  readonly parentId: string | undefined;
}

type ConfigurationField<Declaration extends AnyPlugin> =
  undefined extends PluginConfigurationInput<Declaration>
    ? { readonly configuration?: NoInfer<PluginConfigurationInput<Declaration>> }
    : { readonly configuration: NoInfer<PluginConfigurationInput<Declaration>> };

// Configuration-only updates must be valid for every possible installed declaration.
type SharedConfigurationInput<Declaration extends AnyPlugin> = (
  Declaration extends unknown ? (input: PluginConfigurationInput<Declaration>) => void : never
) extends (input: infer Input) => void
  ? Input
  : never;

export type InstallationDeclaration<Declaration extends AnyPlugin = AnyPlugin> =
  Declaration extends unknown
    ? {
        readonly plugin: Declaration;
        readonly origin?: InstallationOrigin;
      } & ConfigurationField<Declaration>
    : never;

export declare abstract class ChangeSet {
  protected readonly draftIdentity: void;
  readonly install: {
    // Infer a union of complete inputs before checking each Plugin/configuration pair.
    <Input extends { readonly plugin: AnyPlugin }>(
      id: string,
      declaration: Input & NoInfer<InstallationDeclaration<Input['plugin']>>,
      group?: Group,
    ): Installation<Input['plugin']>;
    // A generic adapter can also forward an InstallationDeclaration<P> with P still unresolved.
    <Declaration extends AnyPlugin>(
      id: string,
      declaration: InstallationDeclaration<Declaration>,
      group?: Group,
    ): Installation<Declaration>;
  };
  readonly configure: <Declaration extends AnyPlugin>(
    installation: Installation<Declaration>,
    configuration: NoInfer<SharedConfigurationInput<Declaration>>,
  ) => void;
  readonly replace: <Declaration extends AnyPlugin>(
    installation: Installation<Declaration>,
    declaration: NoInfer<InstallationDeclaration<Declaration>>,
  ) => void;
  readonly remove: <Declaration extends AnyPlugin>(installation: Installation<Declaration>) => void;
  readonly group: (id: string, parent?: Group) => Group;
  readonly removeGroup: (group: Group) => void;
}
