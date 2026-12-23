import type { Readable } from '@dougongjs/reactive';
import type { Event, ExtensionPoint, OptionalService, Requirement, Service } from '../contracts.js';
import type { LifetimeContext } from '../lifetime/lifetime.js';

export type Requirements = Readonly<Record<string, Requirement>>;

export type ResolvedRequirement<R> =
  R extends OptionalService<infer Value>
    ? Value | undefined
    : R extends Service<infer Value>
      ? Value
      : R extends ExtensionPoint<infer Value>
        ? ContributionView<Value>
        : never;

export type ResolvedRequirements<R extends Requirements> = {
  readonly [Alias in keyof R]: ResolvedRequirement<R[Alias]>;
};

/** Valid until the Plugin has stopped. */
export interface PluginContext<R extends Requirements = Requirements> {
  readonly dependencies: ResolvedRequirements<R>;
  readonly lifetime: LifetimeContext;
  readonly events: EventOperations;
  readonly contributions: ContributionOperations;
  readonly logger: Logger;
  readonly metadata: InstanceMetadata;
}

export interface InstanceMetadata {
  readonly hostName: string;
  readonly installationId: string;
  readonly pluginName: string;
  /** Tells the executions of one Installation apart. */
  readonly generation: number;
}

export type EventArguments<T> = [T] extends [void] ? [payload?: T] : [payload: T];

export interface EventOperations {
  /**
   * The listener takes effect when the setup is committed. It ends with the Lifetime, by default
   * that of the Plugin, or earlier through the returned function.
   */
  readonly on: <T>(
    event: Event<T>,
    listener: (payload: T) => unknown,
    lifetime?: LifetimeContext,
  ) => () => void;
  /**
   * Resolves when every listener has finished, or rejects with an `AggregateError` if any have
   * failed. A Plugin cannot emit before its setup is committed.
   */
  readonly emit: <T>(event: Event<T>, ...payload: EventArguments<T>) => Promise<void>;
}

/** An update makes a new entry with the same Installation and key. */
export interface ContributionEntry<T> {
  readonly installation: string;
  readonly key: string;
  readonly value: T;
}

export interface ContributionView<T> extends Readable<readonly ContributionEntry<T>[]> {
  /**
   * Passes the current value of the entry to the callback and returns its result. Until that has
   * settled, the Host refuses to stop the contributing Plugin.
   */
  readonly use: <Result>(
    entry: Pick<ContributionEntry<T>, 'installation' | 'key'>,
    callback: (value: T) => Result,
  ) => Borrowed<Result>;
}

/** The result of a callback, or a Promise of it if it can be awaited. */
export type Borrowed<Result> =
  Result extends PromiseLike<unknown> ? Promise<Awaited<Result>> : Result;

export interface Contribution<T> {
  readonly update: (value: T) => void;
  readonly remove: () => void;
}

export interface ContributionOperations {
  /**
   * The contribution appears when the setup is committed. It ends with the Lifetime, by default
   * that of the Plugin, or earlier through `remove`. Its key is unique for this Installation and
   * point.
   */
  readonly add: <T>(
    point: ExtensionPoint<T>,
    key: string,
    value: T,
    lifetime?: LifetimeContext,
  ) => Contribution<T>;
}

type Log = (message: unknown, ...details: unknown[]) => void;

export interface Logger {
  readonly debug: Log;
  readonly info: Log;
  readonly warn: Log;
  readonly error: Log;
}
