import { type CancellationSource, createCancellation } from "../primitives/cancellation.js";
import type { CancellationSignal } from "../primitives/cancellation-signal.js";
import { isCancellationReason } from "../errors/dougong-error.js";
import { freezeAbortReason } from "../primitives/abort-reason.js";
import { RecordedFailure, type ErrorSnapshot } from "../errors/recorded-failure.js";
import {
  asyncDisposeSymbol,
  disposeSymbol,
  type Awaitable,
  type Publication,
  type Resource,
} from "./resource.js";
import { assertSynchronous, runDeferred } from "../primitives/async-result.js";
import { captureSynchronousDisposer } from "../primitives/disposal-runtime.js";
import { batchSnapshotNotifications } from "../observation/snapshot-view.js";
import type { ObligationKind } from "./lifetime-diagnostics.js";

const invalidResourceMessage = "Resource must implement Symbol.dispose or Symbol.asyncDispose";

const controlHandles = new WeakSet<object>();
const claimedResources = new WeakSet<object>();

export function markControlHandle<Handle extends object>(handle: Handle): Handle {
  controlHandles.add(handle);
  return handle;
}

export function claimResource(resource: Resource): () => Promise<void> {
  if ((typeof resource !== "object" && typeof resource !== "function") || resource === null)
    throw new TypeError(invalidResourceMessage);
  if (controlHandles.has(resource))
    throw new TypeError("Owned control handles cannot be adopted as resources");
  if (claimedResources.has(resource)) throw new TypeError("Resource already has a Lifetime owner");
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
  const asynchronous = (resource as Partial<AsyncDisposable>)[asyncDisposeSymbol];
  if (asynchronous !== undefined && asynchronous !== null) {
    if (typeof asynchronous !== "function")
      throw new TypeError("Symbol.asyncDispose must be a function");
    return () => Reflect.apply(asynchronous, resource, []);
  }
  return captureSynchronousDisposer(resource, invalidResourceMessage);
}

export type Cleanup = () => Awaitable<unknown>;
export type BackgroundTask<T> = (signal: CancellationSignal) => Awaitable<T>;

export interface Task<T = void> extends AsyncDisposable {
  readonly result: Promise<T>;
  [Symbol.asyncDispose](): Promise<void>;
}

export type CleanupKind = Extract<ObligationKind, "cleanup" | "interrupt">;
export type CleanupProtocol = "synchronous" | "asynchronous";

export function createDisposalReason(): Readonly<Error> {
  return freezeAbortReason(Object.assign(new Error("Resource disposed"), { name: "AbortError" }));
}

interface ReleaseObserver {
  readonly releaseFailed: (error: unknown) => void;
  readonly changed: () => void;
}

interface CleanupBinding extends ReleaseObserver {
  readonly cleanup: Cleanup;
  readonly protocol: CleanupProtocol;
  readonly detach: () => void;
}

// The original reason is rethrown to callers; its recorded projection feeds diagnostics.
interface ReleaseFailureRecord {
  readonly reason: unknown;
  readonly snapshot: ErrorSnapshot;
}

function recordReleaseFailure(
  error: unknown,
  observer: ReleaseObserver,
  retain: (failure: ReleaseFailureRecord) => void,
) {
  retain(Object.freeze({ reason: error, snapshot: RecordedFailure.capture(error) }));
  observer.releaseFailed(error);
  observer.changed();
}

interface CleanupReceipt {
  readonly completion: Promise<void>;
  failure?: ReleaseFailureRecord;
}

export class CleanupRecord {
  readonly id: number;
  readonly kind: CleanupKind;
  #state: CleanupBinding | CleanupReceipt | undefined;

  constructor(id: number, kind: CleanupKind, binding: CleanupBinding) {
    this.id = id;
    this.kind = kind;
    this.#state = binding;
  }

  get failure() {
    const state = this.#state;
    return state && "completion" in state ? state.failure : undefined;
  }

  dispose(): Promise<void> {
    const binding = this.#state;
    if (!binding) return Promise.resolve();
    if ("completion" in binding) return binding.completion;

    // Reentrant disposal joins this receipt before user code can run.
    const completion = Promise.withResolvers<void>();
    const receipt: CleanupReceipt = { completion: Object.freeze(completion.promise) };
    this.#state = receipt;
    const { cleanup, protocol, detach } = binding;
    const finish = () => {
      detach();
      completion.resolve();
    };
    const fail = (error: unknown) => {
      recordReleaseFailure(error, binding, (failure) => {
        receipt.failure = failure;
      });
      completion.reject(error);
    };
    if (protocol === "synchronous") {
      void receipt.completion.catch(() => undefined);
      try {
        assertSynchronous(cleanup(), "Synchronous cleanup must not return a Promise");
      } catch (error) {
        fail(error);
        return receipt.completion;
      }
      finish();
    } else {
      void runDeferred(cleanup).then(finish, fail);
    }
    return receipt.completion;
  }

  disposeSynchronously() {
    void this.dispose();
    const failure = this.failure;
    if (failure) throw failure.reason;
  }

  forget() {
    const binding = this.#state;
    if (!binding || "completion" in binding) return;
    this.#state = undefined;
    binding.detach();
  }
}

interface PublicationBinding extends ReleaseObserver {
  readonly detach: () => void;
}

type PublicationState =
  | { readonly phase: "creating" }
  | {
      readonly phase: "owned";
      readonly publication: Publication;
      readonly binding: PublicationBinding;
    }
  | { readonly phase: "withdrawn" }
  | {
      readonly phase: "failed";
      readonly publication: Publication;
      readonly failure: ReleaseFailureRecord;
    };

export class PublicationRecord<Handle extends object = object> {
  readonly id: number;
  readonly handle: Handle;
  #state: PublicationState = { phase: "creating" };

  constructor(
    id: number,
    create: (withdraw: () => void) => Publication & { readonly handle: Handle },
    binding: PublicationBinding,
  ) {
    this.id = id;
    const publication = create(this.#dispose.bind(this));
    this.handle = publication.handle;
    this.#state = { phase: "owned", publication, binding };
  }

  get failure() {
    const state = this.#state;
    return state.phase === "failed" ? state.failure : undefined;
  }

  publish() {
    const state = this.#state;
    if (state.phase === "owned") state.publication.publish();
  }

  withdraw() {
    const state = this.#state;
    if (state.phase === "creating") throw new TypeError("Publication is still being created");
    if (state.phase !== "owned") return;
    this.#state = { phase: "withdrawn" };
    batchSnapshotNotifications(() => {
      try {
        assertSynchronous(
          state.publication[disposeSymbol](),
          "Publication withdrawal must be synchronous",
        );
      } catch (error) {
        recordReleaseFailure(error, state.binding, (failure) => {
          this.#state = { phase: "failed", publication: state.publication, failure };
        });
        return;
      }
      state.binding.detach();
      state.binding.changed();
    });
  }

  #dispose() {
    this.withdraw();
    const failure = this.failure;
    if (failure) throw failure.reason;
  }
}

export class TaskRecord<T> {
  readonly handle: Task<Awaited<T>>;
  readonly settled: Promise<void>;
  #controller: CancellationSource | undefined;
  #detach: (() => void) | undefined;

  // The task starts in a later microtask, after its owner has registered this record.
  constructor(
    task: BackgroundTask<T>,
    owner: CancellationSignal,
    caller: CancellationSignal | undefined,
    report: ((error: unknown) => void) | undefined,
    detach: () => void,
  ) {
    this.#controller =
      caller === undefined ? createCancellation(owner) : createCancellation(owner, caller);
    const { signal } = this.#controller;
    this.#detach = detach;
    const result = runDeferred(() => task(signal));
    this.settled = Object.freeze(
      result.then(
        () => this.#settle(),
        (error: unknown) => {
          if (report && !isCancellationReason(signal, error)) report(error);
          this.#settle();
        },
      ),
    );
    this.handle = Object.freeze({
      result,
      // A bound method keeps the retained handle out of this constructor's closure context,
      // which still references the task function and its error reporter.
      [asyncDisposeSymbol]: this.#dispose.bind(this),
    });
  }

  #settle() {
    this.#controller?.[disposeSymbol]();
    this.#controller = undefined;
    const detach = this.#detach;
    this.#detach = undefined;
    detach?.();
  }

  #dispose() {
    this.#controller?.abort(createDisposalReason());
    return this.settled;
  }
}
