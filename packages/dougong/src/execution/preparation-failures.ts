import { combineFailures } from "../primitives/failures.js";

// Failures inside one preparation attempt are returned together; later ones go to the reporter.
export class PreparationFailures {
  #pending: unknown[] | undefined = [];
  readonly #report: (error: unknown) => void;

  constructor(report: (error: unknown) => void) {
    this.#report = report;
  }

  add(error: unknown) {
    if (this.#pending) this.#pending.push(error);
    else this.#report(error);
  }

  seal(fallback?: unknown): unknown {
    const failures = this.#pending;
    this.#pending = undefined;
    if (!failures?.length) return fallback;
    return combineFailures(failures, "Plugin preparation failed");
  }
}
