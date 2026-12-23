import type { Readable } from '@dougongjs/reactive';
import type { Edit } from '../composition/edits.js';
import type { Binding } from '../composition/graph.js';
import type { Plan } from '../composition/plan.js';
import type { ExtensionPoint, OptionalService, Service } from '../contracts.js';
import type { Failure } from '../errors.js';
import type { LifetimeSnapshot } from '../lifetime/lifetime.js';
import type { Borrowed, ContributionView, InstanceMetadata, Logger } from '../plugin/context.js';

export interface HostOptions {
  readonly name?: string;
  // Receives what Plugins write to their logger.
  readonly log?: (record: HostLogRecord) => void;
  // Receives failures that no caller is waiting for. Without it they are unhandled rejections.
  readonly onError?: (failure: Failure) => void;
}

export interface HostLogRecord {
  readonly level: keyof Logger;
  readonly message: unknown;
  readonly details: readonly unknown[];
  readonly instance: InstanceMetadata;
}

// Runs Installations. Commands run one at a time. One that fails, or is cancelled before it commits,
// brings the previous state back, and where that is impossible the Host is quarantined and stops
// everything.
export interface Host {
  readonly plan: (edits: readonly Edit[], signal?: AbortSignal) => Promise<Plan>;
  readonly apply: (plan: Plan, signal?: AbortSignal) => Promise<void>;
  readonly start: (signal?: AbortSignal) => Promise<void>;
  readonly stop: () => Promise<void>;
  // Passes the Service to the callback and returns its result. Until the callback has finished, no
  // command can stop the providing Instance.
  readonly use: {
    <T, Result>(service: Service<T>, callback: (value: T) => Result): Borrowed<Result>;
    <T, Result>(
      service: OptionalService<T>,
      callback: (value: T | undefined) => Result,
    ): Borrowed<Result>;
  };
  readonly contributions: <T>(point: ExtensionPoint<T>) => ContributionView<T>;
  readonly diagnostics: Readable<HostSnapshot>;
  // Every Instance that still holds something, including those that are starting or stopping.
  readonly inspect: () => readonly InstanceSnapshot[];
}

export interface HostSnapshot {
  readonly name: string;
  readonly status: 'stopped' | 'starting' | 'running' | 'changing' | 'stopping' | 'quarantined';
  // Counts the commits.
  readonly revision: number;
  readonly installations: readonly InstallationSnapshot[];
  readonly bindings: readonly Binding[];
  // What went wrong in the last command that has ended.
  readonly failures: readonly Failure[];
}

export interface InstallationSnapshot {
  readonly id: string;
  readonly pluginName: string;
  readonly origin: unknown;
  readonly status: 'stopped' | 'running' | 'changing' | 'quarantined';
  // The committed Instance, if there is one.
  readonly generation: number | undefined;
}

export interface InstanceSnapshot {
  readonly installation: string;
  readonly generation: number;
  readonly lifetime: LifetimeSnapshot;
}
