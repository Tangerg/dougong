import type { RegistrationRecord } from "../catalog/registration.js";
import { PlatformError } from "../errors/platform-error.js";
import { selectionSupersededCode } from "../errors/error-codes.js";
import type { ActivationPlan } from "./plan.js";

export class ActivationOperation<Reference> {
  readonly signal: AbortSignal;
  readonly #controller = new AbortController();
  #handedOff = false;
  readonly #completion = Promise.withResolvers<void>();
  readonly plan: ActivationPlan<Reference>;

  constructor(plan: ActivationPlan<Reference>, caller: AbortSignal | undefined) {
    const owned = this.#controller.signal;
    this.signal = caller === undefined ? owned : AbortSignal.any([owned, caller]);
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
  }

  statusFor(registration: RegistrationRecord<Reference>, revision: number) {
    if (this.plan.removals.get(registration) === revision) return "removing";
    if (this.plan.selections.get(registration)?.revision === revision) return "activating";
    return undefined;
  }

  supersede(registration: RegistrationRecord<Reference>) {
    if (
      !this.#handedOff &&
      (this.plan.selections.has(registration) || this.plan.removals.has(registration))
    ) {
      this.#controller.abort(
        new PlatformError(
          selectionSupersededCode,
          `Selection for '${registration.name}' changed during activation`,
        ),
      );
    }
  }

  cancel() {
    this.#controller.abort();
  }

  finish() {
    this.#completion.resolve();
  }
}
