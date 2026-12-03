import type { AnyPlugin, PluginConfigurationInput } from "./plugin.js";
import type { ConfigurationValue } from "./configuration.js";

export type InstallationOrigin = Readonly<Record<string, ConfigurationValue>>;
export type InstallationState =
  "pending" | "stopped" | "running" | "changing" | "removed" | "quarantined";

// Protected members survive declaration emit, preserve input invariance and are lost on spread.
export declare abstract class Installation<Declaration extends AnyPlugin = AnyPlugin> {
  protected readonly declaration: (declaration: Declaration) => Declaration;
  readonly id: string;
  readonly groupId: string | undefined;
  readonly status: InstallationState;
  readonly origin: InstallationOrigin | undefined;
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

export type InstallationOptions<Declaration extends AnyPlugin = AnyPlugin> = {
  readonly id: string;
  readonly group?: Group;
  readonly origin?: InstallationOrigin;
} & ConfigurationField<Declaration>;

export type InstallationArguments<Declaration extends AnyPlugin = AnyPlugin> =
  Declaration extends unknown
    ? [plugin: Declaration, options: InstallationOptions<Declaration>]
    : never;

// Configuration-only updates must be valid for every possible installed declaration.
type SharedConfigurationInput<Declaration extends AnyPlugin> = (
  Declaration extends unknown ? (input: PluginConfigurationInput<Declaration>) => void : never
) extends (input: infer Input) => void
  ? Input
  : never;

export type InstallationReplacement<Declaration extends AnyPlugin = AnyPlugin> =
  Declaration extends unknown
    ? {
        readonly plugin: Declaration;
        readonly origin?: InstallationOrigin;
      } & ConfigurationField<Declaration>
    : never;

export declare abstract class ChangeSet {
  protected readonly draftIdentity: void;
  // Inferring the complete tuple preserves correlations that separate parameters would lose.
  readonly install: <Arguments extends readonly [plugin: AnyPlugin, options: unknown]>(
    ...declaration: Arguments & NoInfer<InstallationArguments<Arguments[0]>>
  ) => Installation<Arguments[0]>;
  readonly configure: <Declaration extends AnyPlugin>(
    installation: Installation<Declaration>,
    configuration: NoInfer<SharedConfigurationInput<Declaration>>,
  ) => void;
  readonly replace: <Declaration extends AnyPlugin>(
    installation: Installation<Declaration>,
    replacement: NoInfer<InstallationReplacement<Declaration>>,
  ) => void;
  readonly remove: <Declaration extends AnyPlugin>(installation: Installation<Declaration>) => void;
  readonly group: (id: string, parent?: Group) => Group;
  readonly removeGroup: (group: Group) => void;
}
