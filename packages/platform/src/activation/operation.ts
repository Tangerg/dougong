import {
  createCancellation,
  disposeSymbol,
  isCancellationReason,
  isRestoredCancellation,
  type CancellationSignal,
  type CancellationSource,
} from "dougong";
import { freezeAbortReason } from "dougong/advanced";
import type { Selection } from "./registration.js";
import type { ActivationPlan } from "./plan.js";
import { PlatformError } from "../errors/platform-error.js";
import { selectionSupersededCode } from "../errors/error-codes.js";

export type { ActivationOperation };

class ActivationOperation<Reference> {
  readonly #cancellation: CancellationSource;
  readonly #caller: CancellationSignal | undefined;
  #handedOff = false;
  readonly plan: ActivationPlan<Reference>;

  constructor(
    plan: ActivationPlan<Reference>,
    session: CancellationSignal,
    caller: CancellationSignal | undefined,
  ) {
    this.#cancellation = caller ? createCancellation(session, caller) : createCancellation(session);
    this.#caller = caller;
    this.plan = plan;
  }

  get signal() {
    return this.#cancellation.signal;
  }

  [disposeSymbol]() {
    this.#cancellation[disposeSymbol]();
  }

  get handedOff() {
    return this.#handedOff;
  }

  handoff() {
    this.signal.throwIfAborted();
    this.#handedOff = true;
    // The Core command now excludes reselection and disposal. Only its caller can cancel it.
    return this.#caller;
  }

  isCancellation(error: unknown) {
    return (
      isCancellationReason(this.signal, error) ||
      (this.#handedOff && isRestoredCancellation(this.signal, error))
    );
  }

  statusFor(selection: Selection<Reference>) {
    if (this.plan.removals.has(selection)) return "removing";
    if (this.plan.selections.has(selection)) return "activating";
    return undefined;
  }

  supersede(selection: Selection<Reference>) {
    if (this.#cancellation.signal.aborted) return;
    this.#cancellation.abort(
      freezeAbortReason(
        new PlatformError(
          selectionSupersededCode,
          `Selection for '${selection.registration.name}' changed during activation`,
        ),
      ),
    );
  }

  *affected() {
    yield* this.plan.selections;
    yield* this.plan.removals;
  }
}

// Admission order determines the visible request until a command takes over Core.
// Both diagnostics and supersession need the operations that captured this exact Selection.
export class PendingActivations<Reference> {
  readonly #completions = new Map<ActivationOperation<Reference>, PromiseWithResolvers<void>>();
  readonly #bySelection = new Map<Selection<Reference>, Set<ActivationOperation<Reference>>>();

  get concurrent() {
    return this.#completions.size > 1;
  }

  start(
    plan: ActivationPlan<Reference>,
    session: CancellationSignal,
    caller: CancellationSignal | undefined,
  ) {
    const operation = new ActivationOperation(plan, session, caller);
    this.#completions.set(operation, Promise.withResolvers<void>());
    for (const selection of operation.affected()) {
      const pending = this.#bySelection.get(selection);
      if (pending) pending.add(operation);
      else this.#bySelection.set(selection, new Set([operation]));
    }
    return operation;
  }

  finish(operation: ActivationOperation<Reference>) {
    for (const selection of operation.affected()) {
      const pending = this.#bySelection.get(selection)!;
      pending.delete(operation);
      if (!pending.size) this.#bySelection.delete(selection);
    }
    const completion = this.#completions.get(operation)!;
    this.#completions.delete(operation);
    operation[disposeSymbol]();
    completion.resolve();
  }

  join() {
    return Promise.all(Array.from(this.#completions.values(), ({ promise }) => promise));
  }

  statusFor(selection: Selection<Reference>) {
    const first = this.#bySelection.get(selection)?.values().next().value;
    return first?.statusFor(selection);
  }

  supersede(selections: Iterable<Selection<Reference>>) {
    for (const selection of selections) {
      const pending = this.#bySelection.get(selection);
      if (pending) for (const operation of pending) operation.supersede(selection);
    }
  }
}
