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

// What a Plugin can use from its setup until its Instance has stopped.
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
  // Tells the Instances of one Installation apart. A restart creates a new one.
  readonly generation: number;
}

export type EventArguments<T> = [T] extends [void] ? [payload?: T] : [payload: T];

export interface EventOperations {
  // The listener takes effect when the setup is committed. It ends with the Lifetime, or earlier
  // through the returned function.
  readonly on: <T>(
    event: Event<T>,
    listener: (payload: T) => unknown,
    lifetime?: LifetimeContext,
  ) => () => void;
  // Resolves when every listener has finished, or rejects with everything that failed.
  readonly emit: <T>(event: Event<T>, ...payload: EventArguments<T>) => Promise<void>;
}

// An update replaces the entry. Its Installation and key keep naming the same contribution.
export interface ContributionEntry<T> {
  readonly installation: string;
  readonly key: string;
  readonly value: T;
}

export interface ContributionView<T> extends Readable<readonly ContributionEntry<T>[]> {
  // Passes the current value to the callback and returns its result. Until the callback has
  // finished, no command can stop the contributing Instance.
  readonly use: <Result>(
    entry: Pick<ContributionEntry<T>, 'installation' | 'key'>,
    callback: (value: T) => Result,
  ) => Borrowed<Result>;
}

// What the callback of a borrower returned. If that has to be awaited, the borrower gets a Promise
// of it and the callback has only finished when this settles.
export type Borrowed<Result> =
  Result extends PromiseLike<unknown> ? Promise<Awaited<Result>> : Result;

export interface Contribution<T> {
  readonly update: (value: T) => void;
  readonly remove: () => void;
}

export interface ContributionOperations {
  // The contribution appears when the setup is committed. It disappears with the Lifetime, or
  // earlier through the returned handle.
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
