import { Cancellation, type CancellationSignal } from '../primitives/cancellation.js';
import { isCancellationReason } from '../errors/dougong-error.js';
import type { Awaitable, Resource } from './resource.js';
import { rejectInvalidResult } from '../primitives/async-result.js';
import { bindSynchronousDisposer } from '../primitives/disposal-runtime.js';
import { batchSnapshotNotifications } from '../observation/snapshot-view.js';

const invalidResourceMessage = 'Resource must implement Symbol.dispose or Symbol.asyncDispose';

const controlHandles = new WeakSet<object>();
const claimedResources = new WeakSet<object>();

export function markControlHandle<Handle extends object>(handle: Handle): Handle {
  controlHandles.add(handle);
  return handle;
}

export function claimResource(resource: Resource): () => Promise<void> {
  if ((typeof resource !== 'object' && typeof resource !== 'function') || resource === null)
    throw new TypeError(invalidResourceMessage);
  if (controlHandles.has(resource))
    throw new TypeError('Owned control handles cannot be adopted as resources');
  if (claimedResources.has(resource)) throw new TypeError('Resource already has a Lifetime owner');
  // Reading a disposal method can reenter use() on a different Lifetime.
  claimedResources.add(resource);
  try {
    const dispose = captureDisposer(resource);
    return async () => {
      await dispose();
      claimedResources.delete(resource);
    };
  } catch (error) {
    claimedResources.delete(resource);
    throw error;
  }
}

function captureDisposer(resource: Resource): () => Awaitable<void> {
  const asynchronous = (resource as Partial<AsyncDisposable>)[Symbol.asyncDispose];
  if (asynchronous !== undefined && asynchronous !== null) {
    if (typeof asynchronous !== 'function')
      throw new TypeError('Symbol.asyncDispose must be a function');
    return () => Reflect.apply(asynchronous, resource, []);
  }
  // Direct adoption never owns a resource hidden inside a caller's Promise.
  const synchronous = (resource as Partial<Disposable>)[Symbol.dispose];
  if (typeof synchronous !== 'function') rejectInvalidResult(resource, invalidResourceMessage);
  return bindSynchronousDisposer(resource, synchronous);
}

// Ownership must be registered before the callback runs. Await also preserves native receipt semantics.
export async function runDeferred<T>(operation: () => T): Promise<Awaited<T>> {
  await Promise.resolve();
  return await operation();
}

export type Cleanup = () => Awaitable<unknown>;
export type BackgroundTask<T> = (signal: CancellationSignal) => Awaitable<T>;

export interface Task<T = void> extends AsyncDisposable {
  readonly result: Promise<T>;
  [Symbol.asyncDispose](): Promise<void>;
}

// A rejected value can be undefined, so every failed release keeps it in a record of its own.
export type ReleaseOutcome = { readonly reason: unknown } | void;

export function throwReleaseFailure(outcome: ReleaseOutcome) {
  if (outcome) throw outcome.reason;
}

interface ObligationBinding {
  readonly release: Cleanup;
  readonly released: () => void;
  readonly failed: (reason: unknown) => void;
}

// Runs one release at most once. A failed one stays with its owner, because nothing proves that its
// resource is free.
export class Obligation {
  #binding: ObligationBinding | undefined;
  #completion: Promise<ReleaseOutcome> | undefined;
  #receipt: Promise<void> | undefined;
  #failure: { readonly reason: unknown } | undefined;

  constructor(binding: ObligationBinding) {
    this.#binding = binding;
  }

  release(): Promise<ReleaseOutcome> {
    const started = this.#start();
    if (started) void runDeferred(started.release).then(started.succeed, started.fail);
    return this.#completion!;
  }

  // Runs in the caller's turn, so only a release that never waits can use it. Observers see its
  // effect and the end of the obligation together.
  releaseNow(): ReleaseOutcome {
    const started = this.#start();
    if (started)
      batchSnapshotNotifications(() => {
        try {
          started.release();
        } catch (error) {
          started.fail(error);
          return;
        }
        started.succeed();
      });
    return this.#failure;
  }

  dispose(): Promise<void> {
    return (this.#receipt ??= Object.freeze(this.release().then(throwReleaseFailure)));
  }

  // A deadline ends a wait while the release is still ahead.
  expire(reason: unknown) {
    this.#binding!.failed(reason);
  }

  forget() {
    const binding = this.#binding;
    this.#binding = undefined;
    binding?.released();
  }

  // Reentrant callers must find the release they join before its code can run.
  #start() {
    const binding = this.#binding;
    if (!binding) return undefined;
    this.#binding = undefined;
    const { promise, resolve } = Promise.withResolvers<ReleaseOutcome>();
    this.#completion = promise;
    return {
      release: binding.release,
      succeed: () => {
        binding.released();
        resolve();
      },
      fail: (reason: unknown) => {
        this.#failure = { reason };
        binding.failed(reason);
        resolve(this.#failure);
      },
    };
  }
}

export class TaskRecord<T> {
  readonly result: Promise<Awaited<T>>;
  readonly settled: Promise<void>;
  #controller: Cancellation | undefined;

  // The task starts in a later microtask, after its owner has registered this record.
  constructor(
    task: BackgroundTask<T>,
    owner: CancellationSignal,
    caller: CancellationSignal | undefined,
    report: ((error: unknown) => void) | undefined,
    detach: () => void,
  ) {
    const controller = new Cancellation(caller === undefined ? [owner] : [owner, caller]);
    this.#controller = controller;
    const { signal } = controller;
    const settle = () => {
      controller[Symbol.dispose]();
      this.#controller = undefined;
      detach();
    };
    this.result = runDeferred(() => task(signal));
    this.settled = Object.freeze(
      this.result.then(settle, (error: unknown) => {
        if (report && !isCancellationReason(signal, error)) report(error);
        settle();
      }),
    );
  }

  // Keep the task and reporter out of the retained handle's closure.
  readonly #dispose = () => {
    this.#controller?.abort();
    return this.settled;
  };

  control(): Task<Awaited<T>> {
    return markControlHandle(
      Object.freeze({ result: this.result, [Symbol.asyncDispose]: this.#dispose }),
    );
  }
}
