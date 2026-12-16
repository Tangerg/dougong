import { disposeSymbol } from "../primitives/disposal-runtime.js";
import { type CancellationSource, createCancellation } from "../primitives/cancellation.js";
import type { CancellationSignal } from "../primitives/cancellation-signal.js";
import type { InstallationRecord } from "../composition/installation.js";
import { freezeAbortReason } from "../primitives/abort-reason.js";

type TransitionState =
  | { readonly phase: "request"; readonly controller: CancellationSource }
  | {
      readonly phase: "restoration";
      readonly controller: CancellationSource;
      readonly timer: ReturnType<typeof setTimeout> | undefined;
    }
  | { readonly phase: "closed" };

export class ExecutionTransition {
  readonly phase: "starting" | "changing" | "stopping";
  readonly affected: ReadonlySet<InstallationRecord>;
  #cancellation: TransitionState;

  constructor(
    phase: ExecutionTransition["phase"],
    affected: ReadonlySet<InstallationRecord>,
    caller?: CancellationSignal,
  ) {
    this.phase = phase;
    this.affected = affected;
    const controller = caller === undefined ? createCancellation() : createCancellation(caller);
    this.#cancellation = { phase: "request", controller };
  }

  get signal() {
    if (this.#cancellation.phase === "closed") throw new Error("Execution transition is closed");
    return this.#cancellation.controller.signal;
  }

  checkpoint() {
    this.signal.throwIfAborted();
  }

  // Reconstructing the old execution must not inherit the request that already cancelled its replacement.
  beginRestoration(timeoutMilliseconds: number | undefined) {
    if (this.#cancellation.phase !== "request")
      throw new Error("Execution transition cannot begin restoration again");
    this.close();
    const controller = createCancellation();
    const timer =
      timeoutMilliseconds === undefined
        ? undefined
        : setTimeout(() => {
            controller.abort(
              freezeAbortReason(
                Object.assign(new Error("Restoration preparation timed out"), {
                  name: "TimeoutError",
                }),
              ),
            );
          }, timeoutMilliseconds);
    this.#cancellation = { phase: "restoration", controller, timer };
  }

  // Commit closes cancellation before publishing callbacks can reenter the caller's controller.
  close() {
    const source = this.#cancellation;
    if (source.phase === "request") source.controller[disposeSymbol]();
    else if (source.phase === "restoration") clearTimeout(source.timer);
    this.#cancellation = { phase: "closed" };
  }
}
