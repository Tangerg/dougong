import type {
  ChangeSet,
  Group,
  Installation,
  InitialInstallation,
} from "../composition/declarations.js";
import type { InstanceMetadata } from "../composition/plugin.js";
import type { Logger } from "../contracts/logging.js";
import type { Service, OptionalService, ExtensionPoint } from "../contracts/contracts.js";
import type { ContributionView } from "../contributions/contribution-view.js";
import type { SnapshotView } from "../observation/snapshot-view.js";
import type { HostSnapshot, HostStatus } from "../inspection/diagnostics.js";
import type { Awaitable, ResourceAuthority } from "../contracts/resource.js";
import type { Plan } from "../composition/plan.js";
import type { BindingReport } from "../composition/installation-graph.js";
import type { AnyPlugin } from "../composition/plugin.js";
import type { ResolvedValue, SynchronousResult } from "../primitives/async-result.js";

export interface HostLogRecord {
  readonly level: keyof Logger;
  readonly message: unknown;
  readonly instance?: InstanceMetadata;
  readonly details: readonly unknown[];
}

export interface HostOptions<
  Declarations extends ReadonlyArray<AnyPlugin> = ReadonlyArray<AnyPlugin>,
> {
  readonly resourceAuthority: ResourceAuthority;
  readonly name?: string;
  // Infer Plugins before checking their configuration so union-typed arrays retain each pairing.
  readonly installations?: {
    readonly [Index in keyof Declarations]: {
      readonly plugin: Declarations[Index];
    } & NoInfer<InitialInstallation<Declarations[Index]>>;
  };
  readonly groups?: ReadonlyArray<{ readonly id: string; readonly parentId?: string }>;
  readonly log?: (record: HostLogRecord) => SynchronousResult<void>;
  readonly onError?: (error: unknown) => Awaitable<void>;
  readonly shutdownTimeoutMilliseconds?: number;
  readonly restorationTimeoutMilliseconds?: number;
}

export interface ApplyResult {
  readonly stateRevision: number;
  readonly affectedInstallations: ReadonlyArray<string>;
}

export interface Host {
  readonly name: string;
  readonly status: HostStatus;
  readonly stateRevision: number;
  readonly diagnostics: SnapshotView<HostSnapshot>;
  readonly change: () => ChangeSet;
  readonly plan: (change: ChangeSet, signal?: AbortSignal) => Promise<Plan>;
  readonly apply: (plan: Plan, signal?: AbortSignal) => Promise<ApplyResult>;
  readonly start: (signal?: AbortSignal) => Promise<ApplyResult>;
  readonly stop: () => Promise<ApplyResult>;
  readonly use: {
    <T, Result>(
      service: Service<T>,
      callback: (value: T) => Awaitable<Result>,
    ): Promise<ResolvedValue<Awaited<Result>>>;
    <T, Result>(
      service: OptionalService<T>,
      callback: (value: T | undefined) => Awaitable<Result>,
    ): Promise<ResolvedValue<Awaited<Result>>>;
  };
  readonly contributions: <T>(point: ExtensionPoint<T>) => ContributionView<T>;
  readonly installation: (id: string) => Installation | undefined;
  readonly group: (id: string) => Group | undefined;
  readonly explain: (installationId: string) => ReadonlyArray<BindingReport>;
  [Symbol.asyncDispose](): Promise<void>;
}
