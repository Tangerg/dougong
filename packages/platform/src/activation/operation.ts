import { freezeAbortReason } from "dougong/advanced";
import type { Selection } from "./registration.js";
import type { ActivationPlan } from "./plan.js";
import { PlatformError } from "../errors/platform-error.js";
import { selectionSupersededCode } from "../errors/error-codes.js";

// Supersession cancels through the operation's own controller. Composing one signal per Selection
// would make every cancellation check cost O(selections) in the runtime's AbortSignal.any.
export class ActivationOperation<Reference> {
  readonly signal: AbortSignal;
  readonly #superseded = new AbortController();
  readonly #caller: AbortSignal | undefined;
  #handedOff = false;
  readonly #completion = Promise.withResolvers<void>();
  readonly plan: ActivationPlan<Reference>;

  constructor(
    plan: ActivationPlan<Reference>,
    session: AbortSignal,
    caller: AbortSignal | undefined,
  ) {
    const signals = [this.#superseded.signal, session];
    if (caller) signals.push(caller);
    this.signal = AbortSignal.any(signals);
    this.#caller = caller;
    this.plan = plan;
  }

  get handedOff() {
    return this.#handedOff;
  }
  get settled() {
    return this.#completion.promise;
  }

  handoff() {
    this.signal.throwIfAborted();
    this.#handedOff = true;
    // The Core command now excludes reselection and disposal. Only its caller can cancel it.
    return this.#caller;
  }

  statusFor(selection: Selection<Reference>) {
    if (this.plan.removals.has(selection)) return "removing";
    if (this.plan.selections.has(selection)) return "activating";
    return undefined;
  }

  supersede(selection: Selection<Reference>) {
    if (this.#superseded.signal.aborted || !this.statusFor(selection)) return;
    this.#superseded.abort(
      freezeAbortReason(
        new PlatformError(
          selectionSupersededCode,
          `Selection for '${selection.registration.name}' changed during activation`,
        ),
      ),
    );
  }

  finish() {
    this.#completion.resolve();
  }
}
