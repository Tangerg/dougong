import {
  createCancellation,
  isCancellationReason,
  isRestoredCancellation,
  type CancellationSignal,
  type CancellationSource,
} from 'dougong';
import { freezeAbortReason } from 'dougong/advanced';
import type { Selection } from './registration.js';
import type { ActivationPlan } from './plan.js';
import { PlatformError } from '../errors/platform-error.js';
import { selectionSupersededCode } from '../errors/error-codes.js';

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

  [Symbol.dispose]() {
    this.#cancellation[Symbol.dispose]();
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
      isCancellationReason(this.signal, error)
      || (this.#handedOff && isRestoredCancellation(this.signal, error))
    );
  }

  statusFor(selection: Selection<Reference>) {
    if (this.plan.removals.has(selection)) return 'removing';
    if (this.plan.selections.has(selection)) return 'activating';
    return undefined;
  }

  supersede(selection: Selection<Reference>) {
    if (!this.statusFor(selection) || this.signal.aborted) return;
    this.#cancellation.abort(
      freezeAbortReason(
        new PlatformError(
          selectionSupersededCode,
          `Selection for '${selection.registration.name}' changed during activation`,
        ),
      ),
    );
  }
}

// Admission order determines the visible request until a command takes over Core.
export class PendingActivations<Reference> {
  readonly #completions = new Map<ActivationOperation<Reference>, PromiseWithResolvers<void>>();

  start(
    plan: ActivationPlan<Reference>,
    session: CancellationSignal,
    caller: CancellationSignal | undefined,
  ) {
    const operation = new ActivationOperation(plan, session, caller);
    this.#completions.set(operation, Promise.withResolvers<void>());
    return operation;
  }

  finish(operation: ActivationOperation<Reference>) {
    const completion = this.#completions.get(operation)!;
    this.#completions.delete(operation);
    operation[Symbol.dispose]();
    completion.resolve();
  }

  join() {
    return Promise.all(Array.from(this.#completions.values(), ({ promise }) => promise));
  }

  statusFor(selection: Selection<Reference>) {
    for (const operation of this.#completions.keys()) {
      const status = operation.statusFor(selection);
      if (status) return status;
    }
    return undefined;
  }

  supersede(selections: Iterable<Selection<Reference>>) {
    for (const selection of selections)
      for (const operation of this.#completions.keys()) operation.supersede(selection);
  }
}
