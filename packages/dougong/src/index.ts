export { createHost } from './execution/engine.js';
export type {
  Host,
  HostLogRecord,
  HostOptions,
  HostSnapshot,
  InstallationSnapshot,
  InstanceSnapshot,
} from './execution/host.js';
export {
  configure,
  install,
  remove,
  replace,
  type Edit,
  type InstallationDeclaration,
} from './composition/edits.js';
export type { PlainData } from './data.js';
export type { Binding } from './composition/graph.js';
export type { Plan, PlannedChange, RestartCause } from './composition/plan.js';
export {
  capturePlugin,
  definePlugin,
  type AnyPlugin,
  type ConfigurationInput,
  type Plugin,
  type ProvidedServices,
  type Provisions,
} from './plugin/plugin.js';
export type {
  Contribution,
  ContributionEntry,
  ContributionOperations,
  ContributionView,
  EventArguments,
  EventOperations,
  InstanceMetadata,
  Logger,
  PluginContext,
  Requirements,
  ResolvedRequirement,
  ResolvedRequirements,
} from './plugin/context.js';
export type { CallbackResult } from './lifetime/callback.js';
export type {
  ChildLifetime,
  Cleanup,
  LifetimeContext,
  LifetimePhase,
  LifetimeSnapshot,
} from './lifetime/lifetime.js';
export { observe } from './lifetime/observe.js';
export { isCancellationReason, waitForResult } from './lifetime/cancellation.js';
export { DougongError, type ErrorDetails, type Failure } from './errors.js';
export type { Readable } from '@dougongjs/reactive';
