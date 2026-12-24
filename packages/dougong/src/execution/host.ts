import type { Readable } from '@dougongjs/reactive';
import type { Edit } from '../composition/edits.js';
import type { Binding } from '../composition/graph.js';
import type { Plan } from '../composition/plan.js';
import type { ExtensionPoint, OptionalService, Service } from '../contracts.js';
import type { PlainData } from '../data.js';
import type { Failure } from '../errors.js';
import type { CallbackResult } from '../lifetime/callback.js';
import type { LifetimeSnapshot } from '../lifetime/lifetime.js';
import type { ContributionView, InstanceMetadata, Logger } from '../plugin/context.js';

export interface HostOptions {
  readonly name?: string;
  readonly log?: (record: HostLogRecord) => void;
  /** Receives failures that no caller waits for. Without it they become unhandled rejections. */
  readonly onError?: (failure: Failure) => void;
}

export interface HostLogRecord {
  readonly level: keyof Logger;
  readonly message: unknown;
  readonly details: readonly unknown[];
  readonly instance: InstanceMetadata;
}

/**
 * `apply`, `start` and `stop` are commands. One runs at a time, and others are refused meanwhile.
 * If a command fails or is cancelled, the Host returns to its previous state. If it cannot, it is
 * quarantined: it stops everything and accepts no more commands.
 */
export interface Host {
  /** Checks the edits in the given order and validates configurations. Nothing starts or stops. */
  readonly plan: (edits: readonly Edit[], signal?: AbortSignal) => Promise<Plan>;
  readonly apply: (plan: Plan, signal?: AbortSignal) => Promise<void>;
  readonly start: (signal?: AbortSignal) => Promise<void>;
  readonly stop: () => Promise<void>;
  /**
   * Passes the Service to the callback and returns its result. Until that has settled, the Host
   * refuses to stop the providing Plugin.
   */
  readonly use: {
    <T, Result>(service: Service<T>, callback: (value: T) => Result): CallbackResult<Result>;
    <T, Result>(
      service: OptionalService<T>,
      callback: (value: T | undefined) => Result,
    ): CallbackResult<Result>;
  };
  readonly contributions: <T>(point: ExtensionPoint<T>) => ContributionView<T>;
  readonly diagnostics: Readable<HostSnapshot>;
  /** Lists every Instance that still holds something, even while it is starting or stopping. */
  readonly inspect: () => readonly InstanceSnapshot[];
}

export interface HostSnapshot {
  readonly name: string;
  readonly status: 'stopped' | 'starting' | 'running' | 'changing' | 'stopping' | 'quarantined';
  /** Counts the commits. */
  readonly revision: number;
  readonly installations: readonly InstallationSnapshot[];
  readonly bindings: readonly Binding[];
  /** What went wrong in the last command that has ended. */
  readonly failures: readonly Failure[];
}

export interface InstallationSnapshot {
  readonly id: string;
  readonly pluginName: string;
  readonly origin: PlainData;
  readonly status: 'stopped' | 'running' | 'changing' | 'quarantined';
  /** The Instance that is running, if there is one. */
  readonly generation: number | undefined;
}

export interface InstanceSnapshot {
  readonly installation: string;
  readonly generation: number;
  readonly lifetime: LifetimeSnapshot;
}
