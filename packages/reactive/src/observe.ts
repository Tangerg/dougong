import { asyncDisposeSymbol, captureSynchronousDisposer } from "./disposal-runtime.js";
import type { CancellationSignal } from "./cancellation-signal.js";
import { captureReadable, type CapturedReadable, type Readable } from "./readable.js";
import { SourceReader } from "./source-reader.js";
import { assertEffectAllowed } from "./signals.js";
import { asyncDisposerOf, failAttachment } from "./protocol.js";
import {
  assertSynchronous,
  observeCompletion,
  runDeferred,
  type SynchronousResult,
} from "./async-result.js";
import { combineFailures } from "./failures.js";

export interface ObservationTask extends AsyncDisposable {
  readonly result: PromiseLike<unknown>;
}

export interface ObservationOwner<Child extends AsyncDisposable = AsyncDisposable> {
  readonly defer: (dispose: () => unknown) => AsyncDisposable;
  readonly child: (label: string) => Child;
  readonly spawn: (
    task: (signal: CancellationSignal) => void | PromiseLike<void>,
  ) => ObservationTask;
}

export type Observer<T, Child extends AsyncDisposable, Result = void> = (
  value: T,
  lifetime: Child,
) => SynchronousResult<Result>;

type Release = () => PromiseLike<void>;

interface ClosingRegistration {
  readonly receipt: Promise<void>;
  joinedCleanup: boolean;
}

interface ObservationGeneration<T> {
  disposal: Release | Promise<void>;
  observed: { readonly value: T } | undefined;
}

interface ObservationBinding<T, Child extends AsyncDisposable> {
  readonly createChild: () => Child;
  readonly read: () => T;
  readonly observer: (value: T, lifetime: Child) => unknown;
}

// Serialize replacement so the previous resource owner finishes before the next observer begins.
class Observation<T, Child extends AsyncDisposable> {
  #binding: ObservationBinding<T, Child> | undefined;
  #unsubscribe: (() => void) | undefined;
  #current: ObservationGeneration<T> | undefined;
  #starting = false;
  readonly #reader = new SourceReader();
  #drainTask: Release | undefined;
  #registration: Release | ClosingRegistration | undefined;
  #wakeDrain: (() => void) | undefined;
  #disposePromise: Promise<void> | undefined;

  constructor(binding: ObservationBinding<T, Child>) {
    this.#binding = binding;
  }

  start(
    registration: Release,
    subscribe: CapturedReadable<T>["subscribe"],
    spawn: ObservationOwner<Child>["spawn"],
  ) {
    this.#starting = true;
    try {
      this.#requireBinding();
      this.#registration = registration;
      this.#unsubscribe = subscribe(() => this.#invalidate());
      this.#createCurrent();
      this.#requireBinding();
      // Inline spawn must not stop the observation before its cancellation handle has been captured.
      const runner = spawn((signal) => Promise.resolve().then(() => this.#drain(signal)));
      const cancel = asyncDisposerOf(
        runner,
        "ObservationOwner.spawn() must return an ObservationTask",
      );
      // Once cancellation is available, rollback owns the runner even if its result is malformed.
      this.#drainTask = cancel;
      const settled = () => {
        // A scheduler can cancel without dispatching the drain. The handle retains any cleanup failure.
        if (this.#binding) void this.#stop().catch(() => undefined);
      };
      if (!observeCompletion(runner.result, settled))
        throw new TypeError("ObservationTask.result must be a PromiseLike");
    } finally {
      this.#starting = false;
    }
  }

  readonly handle = Object.freeze({ [asyncDisposeSymbol]: () => this.#closeRegistration() });

  #closeRegistration() {
    const registration = this.#registration;
    if (!registration) return this.#dispose();
    if (typeof registration !== "function") return registration.receipt;
    // The owner may reject without invoking the cleanup or reenter while closing it.
    const completion = Promise.withResolvers<void>();
    const closing = { receipt: completion.promise, joinedCleanup: false };
    this.#registration = closing;
    const resources = this.#dispose();
    void Promise.allSettled([resources, runDeferred(registration)]).then(([local, owner]) => {
      // Equal reasons can come from independent failures. Only a cleanup the owner
      // actually joined can be forwarded through its unregistration receipt.
      const errors: unknown[] = [];
      if (local.status === "rejected") errors.push(local.reason);
      if (
        owner.status === "rejected" &&
        (!closing.joinedCleanup ||
          local.status === "fulfilled" ||
          !Object.is(local.reason, owner.reason))
      )
        errors.push(owner.reason);
      if (errors.length) completion.reject(combineFailures(errors, "Observation shutdown failed"));
      else completion.resolve();
    });
    return completion.promise;
  }

  readonly ownerCleanup = () => {
    if (typeof this.#registration === "object") this.#registration.joinedCleanup = true;
    return this.#dispose();
  };

  failConstruction(cause: unknown, unregister: Release | undefined): never {
    const failures: unknown[] = [];
    void this.#dispose(failures).catch(() => undefined);
    failAttachment("Observation construction failed", cause, failures, unregister);
  }

  #dispose(errors: unknown[] = []) {
    if (this.#disposePromise) return this.#disposePromise;
    const completion = Promise.withResolvers<void>();
    this.#disposePromise = completion.promise;
    if (typeof this.#registration === "function") this.#registration = undefined;
    this.#binding = undefined;
    if (this.#current) this.#current.observed = undefined;
    this.#wakeDrain?.();
    // A reentrant close must also join resources the active factory has not returned yet.
    const work = this.#starting
      ? Promise.resolve().then(() => this.#disposeResources(errors))
      : this.#disposeResources(errors);
    void work.then(completion.resolve, completion.reject);
    return completion.promise;
  }

  async #disposeResources(errors: unknown[]) {
    const unsubscribe = this.#unsubscribe;
    this.#unsubscribe = undefined;
    try {
      unsubscribe?.();
    } catch (error) {
      errors.push(error);
    }
    try {
      await this.#takeDrainTask()?.();
    } catch (error) {
      errors.push(error);
    }
    try {
      await this.#releaseCurrent();
    } catch (error) {
      errors.push(error);
    }
    if (errors.length) throw combineFailures(errors, "Observation cleanup failed");
  }

  #invalidate() {
    if (this.#binding && this.#reader.invalidate()) this.#wakeDrain?.();
  }

  async #drain(signal: CancellationSignal) {
    const errors: unknown[] = [];
    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = captureSynchronousDisposer(
        signal.onAbort(() => this.#wakeDrain?.()),
        "CancellationSignal.onAbort() must return a Disposable",
      );
      while (this.#binding && !signal.aborted) {
        if (this.#reader.dirty) {
          await this.#replaceCurrent(signal);
        } else {
          const wake = Promise.withResolvers<void>();
          this.#wakeDrain = wake.resolve;
          await wake.promise;
          this.#wakeDrain = undefined;
        }
      }
    } catch (error) {
      errors.push(error);
    }
    try {
      unsubscribe?.();
    } catch (error) {
      errors.push(error);
    }
    if (this.#binding) {
      try {
        await this.#stop();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length) throw combineFailures(errors, "Observation drain and cleanup failed");
  }

  #read(get: () => T, signal?: CancellationSignal) {
    const result = this.#reader.read(get, () => !!this.#binding && !signal?.aborted);
    if (result?.outcome === "error") throw result.error;
    return result;
  }

  async #replaceCurrent(signal: CancellationSignal) {
    const binding = this.#binding;
    if (!binding || signal.aborted) return;
    const beforeCleanup = this.#read(binding.read, signal);
    if (!beforeCleanup) return;
    // Notifications can preserve the value; compare again before tearing down its live resources.
    const observed = this.#current?.observed;
    if (observed && Object.is(beforeCleanup.value, observed.value)) return;

    try {
      await this.#releaseCurrent();
    } catch (error) {
      // Disposal joins this exact release; its rejection already includes the failed child.
      if (this.#binding) await this.#stop();
      throw error;
    }
    if (!this.#binding || signal.aborted) return;

    this.#createCurrent(signal);
  }

  #createCurrent(signal?: CancellationSignal) {
    const { createChild, read, observer } = this.#requireBinding();
    const child = createChild();
    const generation: ObservationGeneration<T> = {
      disposal: asyncDisposerOf(child, "ObservationOwner.child() must return an AsyncDisposable"),
      observed: undefined,
    };
    this.#current = generation;
    // Creating a child can synchronously change the source, so subscribe before ownership and read afterward.
    if (!this.#binding || signal?.aborted) return;
    const observed = this.#read(read, signal);
    if (!observed) return;
    const result = observer(observed.value, child);
    assertSynchronous(result, "Observers must be synchronous; use owner.spawn() for async work");
    if (this.#binding) generation.observed = observed;
  }

  #releaseCurrent() {
    const current = this.#current;
    if (!current) return;
    // Hand off the child once. Replacement and shutdown join the receipt, including its rejection.
    if (typeof current.disposal === "function") {
      current.observed = undefined;
      current.disposal = runDeferred(current.disposal);
    }
    return current.disposal;
  }

  #takeDrainTask() {
    const runner = this.#drainTask;
    this.#drainTask = undefined;
    return runner;
  }

  #stop() {
    // A stopping or settled drain must not join itself through the owner's cleanup.
    this.#drainTask = undefined;
    return this.#closeRegistration();
  }

  #requireBinding() {
    const binding = this.#binding;
    if (!binding) throw new Error("Observation is not active");
    return binding;
  }
}

export function observe<T, Child extends AsyncDisposable, Result = void>(
  owner: ObservationOwner<Child>,
  source: Readable<T>,
  observer: Observer<T, Child, Result>,
): AsyncDisposable {
  assertEffectAllowed("start an observation");
  const readable = captureReadable(source, "observe()");
  if (typeof observer !== "function") throw new TypeError("Observer must be a function");
  const defer = owner?.defer;
  const child = owner?.child;
  const spawn = owner?.spawn;
  if (typeof defer !== "function" || typeof child !== "function" || typeof spawn !== "function")
    throw new TypeError("observe() expects an observation owner");
  const observation = new Observation<T, Child>({
    createChild: () => Reflect.apply(child, owner, ["observation"]),
    read: readable.get,
    observer,
  });
  // A retained cleanup must not capture this factory's scope, which holds the owner.
  let unregister: Release | undefined;
  try {
    unregister = asyncDisposerOf(
      Reflect.apply(defer, owner, [observation.ownerCleanup]),
      "ObservationOwner.defer() must return an AsyncDisposable",
    );
    observation.start(unregister, readable.subscribe, (task) =>
      Reflect.apply(spawn, owner, [task]),
    );
    return observation.handle;
  } catch (error) {
    return observation.failConstruction(error, unregister);
  }
}
