import type { Selection } from "./registration.js";
import type { ActivationPlan } from "./plan.js";

export class ActivationOperation<Reference> {
  readonly signal: AbortSignal;
  readonly #caller: AbortSignal | undefined;
  #handedOff = false;
  readonly #completion = Promise.withResolvers<void>();
  readonly plan: ActivationPlan<Reference>;

  constructor(
    plan: ActivationPlan<Reference>,
    session: AbortSignal,
    caller: AbortSignal | undefined,
  ) {
    const signals = [session];
    if (caller) signals.push(caller);
    for (const selection of plan.selections) signals.push(selection.signal);
    for (const removal of plan.removals) signals.push(removal.signal);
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

  finish() {
    this.#completion.resolve();
  }
}
