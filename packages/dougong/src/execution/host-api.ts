import type { ScheduleDeadline } from '../primitives/deadline.js';
import type { CancellationSignal } from '../primitives/cancellation.js';
import type { ChangeSet, Group, Installation } from '../composition/declarations.js';
import type { InstanceMetadata } from '../composition/plugin.js';
import type { Logger } from '../observation/logger.js';
import type { Service, OptionalService, ExtensionPoint } from '../contracts/contracts.js';
import type { ContributionView } from '../contributions/contribution-view.js';
import type { SnapshotView } from '../observation/snapshot-view.js';
import type { HostSnapshot, HostStatus, InstanceSnapshot } from '../inspection/diagnostics.js';
import type { Awaitable } from '../lifetime/resource.js';
import type { Plan } from '../composition/plan.js';
import type { SynchronousResult } from '../primitives/async-result.js';

export interface HostLogRecord {
  readonly level: keyof Logger;
  readonly message: unknown;
  readonly instance?: InstanceMetadata;
  readonly details: readonly unknown[];
}

export interface HostOptions {
  readonly name?: string;
  readonly log?: (record: HostLogRecord) => SynchronousResult<void>;
  readonly onError?: (error: unknown) => Awaitable<void>;
  readonly shutdownDeadline?: ScheduleDeadline;
  readonly restorationDeadline?: ScheduleDeadline;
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
  readonly instances: SnapshotView<ReadonlyArray<InstanceSnapshot>>;
  readonly reportError: (error: unknown) => void;
  readonly change: () => ChangeSet;
  readonly plan: (change: ChangeSet, signal?: CancellationSignal) => Promise<Plan>;
  readonly apply: (plan: Plan, signal?: CancellationSignal) => Promise<ApplyResult>;
  readonly start: (signal?: CancellationSignal) => Promise<ApplyResult>;
  readonly stop: () => Promise<ApplyResult>;
  readonly use: {
    <T, Result>(
      service: Service<T>,
      callback: (value: T) => Awaitable<Result>,
    ): Promise<Awaited<Result>>;
    <T, Result>(
      service: OptionalService<T>,
      callback: (value: T | undefined) => Awaitable<Result>,
    ): Promise<Awaited<Result>>;
  };
  readonly useSync: {
    <T, Result>(service: Service<T>, callback: (value: T) => SynchronousResult<Result>): Result;
    <T, Result>(
      service: OptionalService<T>,
      callback: (value: T | undefined) => SynchronousResult<Result>,
    ): Result;
  };
  readonly contributions: <T>(point: ExtensionPoint<T>) => ContributionView<T>;
  readonly installation: (id: string) => Installation | undefined;
  readonly group: (id: string) => Group | undefined;
  [Symbol.asyncDispose](): Promise<void>;
}
