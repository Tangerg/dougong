import { isCancellationReason } from "../contracts/errors.js";
import { RecordedFailure } from "../contracts/recorded-failure.js";
import {
  asyncDisposeSymbol,
  disposeSymbol,
  type AsyncDisposable,
  type Awaitable,
  type Disposable,
  type Publication,
  type Resource,
} from "../contracts/resource.js";
import { assertSynchronous } from "../primitives/async-result.js";
import { batchSnapshotNotifications } from "../observation/snapshot-view.js";
import type { ObligationKind } from "./lifetime-diagnostics.js";

const invalidResourceMessage = "Resource must implement Symbol.dispose or Symbol.asyncDispose";

// A control handle ends its own operation; adopting it would make shutdown wait on itself.
const controlHandles = new WeakSet<object>();
// An external resource has one Lifetime owner until its release succeeds.
const claimedResources = new WeakSet<object>();

export function markControlHandle<Handle extends object>(handle: Handle): Handle {
  controlHandles.add(handle);
  return handle;
}

export function claimResource(resource: Resource): () => void {
  if (controlHandles.has(resource))
    throw new TypeError("Owned control handles cannot be adopted as resources");
  if (claimedResources.has(resource)) throw new TypeError("Resource already has a Lifetime owner");
  claimedResources.add(resource);
  return () => {
    claimedResources.delete(resource);
  };
}

export function captureDisposer(resource: Resource): () => Awaitable<void> {
  if ((typeof resource !== "object" && typeof resource !== "function") || resource === null)
    throw new TypeError(invalidResourceMessage);
  const asynchronous = (resource as Partial<AsyncDisposable>)[asyncDisposeSymbol];
  if (asynchronous !== undefined && asynchronous !== null) {
    if (typeof asynchronous !== "function")
      throw new TypeError("Symbol.asyncDispose must be a function");
    return () => asynchronous.call(resource);
  }
  const synchronous = (resource as Partial<Disposable>)[disposeSymbol];
  if (typeof synchronous !== "function") throw new TypeError(invalidResourceMessage);
  return () => assertSynchronous(synchronous.call(resource), "Symbol.dispose must be synchronous");
}

export type Cleanup = () => Awaitable<unknown>;
export type BackgroundTask<T> = (signal: AbortSignal) => Awaitable<T>;

export interface Task<T = void> extends AsyncDisposable {
  readonly result: Promise<T>;
  [Symbol.asyncDispose](): Promise<void>;
}

export type CleanupKind = Extract<ObligationKind, "cleanup" | "interrupt">;
export type CleanupProtocol = "synchronous" | "asynchronous";

export function createDisposalReason() {
  const reason = new DOMException("Resource disposed", "AbortError");
  // Independent cancellation needs its own identity, without retaining completed stack frames.
  Reflect.set(reason, "stack", undefined);
  return Object.freeze(reason);
}

interface ReleaseObserver {
  readonly releaseFailed: (error: unknown) => void;
  readonly changed: () => void;
}

interface CleanupBinding extends ReleaseObserver {
  readonly cleanup: Cleanup;
  readonly protocol: CleanupProtocol;
  readonly releaseClaim?: () => void;
  readonly detach: () => void;
}

// The original reason is rethrown to callers; its recorded projection feeds diagnostics.
interface ReleaseFailureRecord {
  readonly reason: unknown;
  readonly recorded: RecordedFailure;
}

function recordReleaseFailure(
  error: unknown,
  observer: ReleaseObserver,
  retain: (failure: ReleaseFailureRecord) => void,
) {
  retain(Object.freeze({ reason: error, recorded: new RecordedFailure(error) }));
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
    const { cleanup, protocol, releaseClaim, detach } = binding;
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
        releaseClaim?.();
      } catch (error) {
        fail(error);
        return receipt.completion;
      }
      finish();
    } else {
      void Promise.resolve()
        .then(() => cleanup())
        .then(() => {
          releaseClaim?.();
        })
        .then(finish, fail);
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
  #controller: AbortController | undefined = new AbortController();
  #detach: (() => void) | undefined;

  // The task starts in a later microtask, after its owner has registered this record.
  constructor(
    task: BackgroundTask<T>,
    report: ((error: unknown) => void) | undefined,
    detach: () => void,
  ) {
    const { signal } = this.#controller!;
    this.#detach = detach;
    const result = Promise.resolve().then(() => Promise.resolve(task(signal)));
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

  cancel(reason: unknown) {
    const controller = this.#controller;
    this.#controller = undefined;
    controller?.abort(reason);
  }

  #settle() {
    this.#controller = undefined;
    const detach = this.#detach;
    this.#detach = undefined;
    detach?.();
  }

  #dispose() {
    this.cancel(createDisposalReason());
    return this.settled;
  }
}
