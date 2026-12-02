import type { RegistrationRecord } from "../catalog/registration.js";
import { PlatformError } from "../errors/platform-error.js";
import { selectionSupersededCode } from "../errors/error-codes.js";
import type { ActivationPlan } from "./plan.js";

export class ActivationOperation<Reference> {
  readonly signal: AbortSignal;
  readonly #controller = new AbortController();
  #phase: "preparing" | "executing" | "settled" = "preparing";
  readonly #completion = Promise.withResolvers<void>();
  readonly plan: ActivationPlan<Reference>;
  readonly #roles = new Map<
    RegistrationRecord<Reference>,
    { readonly revision: number; readonly status: "activating" | "removing" }
  >();

  constructor(plan: ActivationPlan<Reference>, caller: AbortSignal | undefined) {
    const owned = this.#controller.signal;
    this.signal = caller === undefined ? owned : AbortSignal.any([owned, caller]);
    this.plan = plan;
    for (const { registration, revision } of plan.selections)
      this.#roles.set(registration, { revision, status: "activating" });
    for (const { registration, revision } of plan.removals)
      this.#roles.set(registration, { revision, status: "removing" });
  }

  get handedOff() {
    return this.#phase === "executing";
  }
  get settled() {
    return this.#completion.promise;
  }

  checkpoint() {
    this.signal.throwIfAborted();
  }

  handoff() {
    if (this.#phase !== "preparing") throw new Error("Activation operation is not preparing");
    this.checkpoint();
    this.#phase = "executing";
  }

  statusFor(registration: RegistrationRecord<Reference>, revision: number) {
    const role = this.#roles.get(registration);
    return role?.revision === revision ? role.status : undefined;
  }

  supersede(registration: RegistrationRecord<Reference>) {
    if (this.#phase === "preparing" && this.#roles.has(registration)) {
      this.#controller.abort(
        new PlatformError(
          selectionSupersededCode,
          `Selection for '${registration.name}' changed during activation`,
        ),
      );
    }
  }

  cancel() {
    if (this.#phase !== "settled") this.#controller.abort();
  }

  finish() {
    this.#phase = "settled";
    this.#completion.resolve();
  }
}
