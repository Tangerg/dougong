export type { ScheduleDeadline } from './primitives/deadline.js';
export {
  createCancellation,
  type CancellationSignal,
  type CancellationSource,
} from './primitives/cancellation.js';
export { createHost } from './execution/host.js';
export type { Host, HostOptions, HostLogRecord, ApplyResult } from './execution/host-api.js';
export type {
  ChangeSet,
  Group,
  Installation,
  InstallationDeclaration,
  InstallationOrigin,
  InstallationState,
} from './composition/declarations.js';
export {
  definePlugin,
  type Plugin,
  type PluginAuthoring,
  type PluginContractDescriptor,
  type AnyPlugin,
  type PluginContext,
  type Requirements,
  type Provisions,
  type ResolvedRequirement,
  type ResolvedRequirements,
  type ProvidedServices,
  type InstanceMetadata,
} from './composition/plugin.js';
export {
  captureConfiguration,
  type ConfigurationValue,
  type ReadonlyConfiguration,
} from './primitives/data-capture.js';
export {
  describePlugin,
  type PluginDescriptor,
  type PluginConfigurationDescriptor,
  type PluginDescriptionOptions,
} from './composition/plugin-description.js';
export type {
  Plan,
  PlanReport,
  InstallationImpact,
  PlanOperation,
  DeclarationSnapshot,
} from './composition/plan.js';
export type { BindingReport } from './composition/installation-graph.js';
export type {
  HostSnapshot,
  HostStatus,
  InstallationSnapshot,
  InstanceSnapshot,
  GroupSnapshot,
} from './inspection/diagnostics.js';
export type { SnapshotView } from './observation/snapshot-view.js';
export type { LifetimeContext, ChildLifetime } from './lifetime/lifetime.js';
export { observe, type Observer } from './lifetime/observe.js';
export type { Readable } from './primitives/readable.js';
export type { Task, Cleanup, BackgroundTask } from './lifetime/obligations.js';
export type {
  LifetimePhase,
  LifetimeSnapshot,
  UnresolvedObligation,
} from './lifetime/lifetime-diagnostics.js';
export type { Contribution } from './contributions/contribution-store.js';
export {
  retainContributions,
  type RetainedContributions,
} from './contributions/retained-contributions.js';
export type { ContributionEntry } from './contributions/contribution-entry.js';
export type {
  ContributionLease,
  ContributionView,
  RetainedContribution,
} from './contributions/contribution-view.js';
export type { ContributionOperations } from './contributions/contribution-registry.js';
export type { EventListener, EventOperations, EventArguments } from './events/event-hub.js';
export type { Logger } from './observation/logger.js';
export {
  DougongError,
  ConfigurationValidationError,
  isCancellationReason,
  isRestoredCancellation,
  type ErrorDetails,
} from './errors/dougong-error.js';
export { RecordedFailure, type ErrorSnapshot } from './errors/recorded-failure.js';
export type { Resource, Awaitable } from './lifetime/resource.js';
