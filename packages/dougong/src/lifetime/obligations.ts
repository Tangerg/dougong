import {
  createCancellation,
  type CancellationSignal,
  type CancellationSource,
} from "../primitives/cancellation.js";
import { isCancellationReason } from "../errors/dougong-error.js";
import { freezeAbortReason } from "../primitives/abort-reason.js";
import { ReleaseFailure, type ReleaseOutcome, throwReleaseFailure } from "./release-failure.js";
import type { Awaitable, Publication, Resource } from "./resource.js";
import { assertSynchronous, runDeferred } from "../primitives/async-result.js";
import { bindSynchronousDisposer } from "../primitives/disposal-runtime.js";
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
  const asynchronous = (resource as Partial<AsyncDisposable>)[Symbol.asyncDispose];
  if (asynchronous !== undefined && asynchronous !== null) {
    if (typeof asynchronous !== "function")
      throw new TypeError("Symbol.asyncDispose must be a function");
    return () => Reflect.apply(asynchronous, resource, []);
  }
  // Direct adoption never owns a resource hidden inside a caller's Promise.
  const synchronous = (resource as Partial<Disposable>)[Symbol.dispose];
  if (typeof synchronous !== "function") {
    assertSynchronous(resource, invalidResourceMessage);
    throw new TypeError(invalidResourceMessage);
  }
  return bindSynchronousDisposer(resource, synchronous);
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
  readonly releaseFailed: (failure: ReleaseFailure) => void;
  readonly failureRecorded: () => void;
}

interface CleanupBinding extends ReleaseObserver {
  readonly cleanup: Cleanup;
  readonly protocol: CleanupProtocol;
  readonly detach: () => void;
}

interface CleanupReceipt {
  readonly completion: Promise<ReleaseOutcome>;
  direct?: Promise<void>;
  failure?: ReleaseFailure;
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
    const receipt = this.#beginRelease();
    if (!receipt) return Promise.resolve();
    return (receipt.direct ??= Object.freeze(receipt.completion.then(throwReleaseFailure)));
  }

  release(): Promise<ReleaseOutcome> {
    return this.#beginRelease()?.completion ?? Promise.resolve();
  }

  #beginRelease(): CleanupReceipt | undefined {
    const binding = this.#state;
    if (!binding || "completion" in binding) return binding;

    // Reentrant disposal joins this receipt before user code can run.
    const completion = Promise.withResolvers<ReleaseOutcome>();
    const receipt: CleanupReceipt = { completion: completion.promise };
    this.#state = receipt;
    const { cleanup, protocol, detach } = binding;
    const finish = () => {
      detach();
      completion.resolve();
    };
    const fail = (error: unknown) => {
      const failure = new ReleaseFailure(error, binding.failureRecorded);
      receipt.failure = failure;
      binding.releaseFailed(failure);
      completion.resolve(failure);
    };
    if (protocol === "synchronous") {
      try {
        assertSynchronous(cleanup(), "Synchronous cleanup must not return a Promise");
      } catch (error) {
        fail(error);
        return receipt;
      }
      finish();
    } else {
      void runDeferred(cleanup).then(finish, fail);
    }
    return receipt;
  }

  disposeSynchronously() {
    const failure = this.#beginRelease()?.failure;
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
  readonly changed: () => void;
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
      readonly failure: ReleaseFailure;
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
    const publication = create(this.#dispose);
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
          state.publication[Symbol.dispose](),
          "Publication withdrawal must be synchronous",
        );
      } catch (error) {
        const failure = new ReleaseFailure(error, state.binding.failureRecorded);
        this.#state = { phase: "failed", publication: state.publication, failure };
        state.binding.releaseFailed(failure);
        return;
      }
      state.binding.detach();
      state.binding.changed();
    });
  }

  readonly #dispose = () => {
    this.withdraw();
    const failure = this.failure;
    if (failure) throw failure.reason;
  };
}

export class TaskRecord<T> {
  readonly result: Promise<Awaited<T>>;
  readonly settled: Promise<void>;
  #controller: CancellationSource | undefined;

  // The task starts in a later microtask, after its owner has registered this record.
  constructor(
    task: BackgroundTask<T>,
    owner: CancellationSignal,
    caller: CancellationSignal | undefined,
    report: ((error: unknown) => void) | undefined,
    detach: () => void,
  ) {
    const controller =
      caller === undefined ? createCancellation(owner) : createCancellation(owner, caller);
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
    this.#controller?.abort(createDisposalReason());
    return this.settled;
  };

  control(): Task<Awaited<T>> {
    return markControlHandle(
      Object.freeze({ result: this.result, [Symbol.asyncDispose]: this.#dispose }),
    );
  }
}
