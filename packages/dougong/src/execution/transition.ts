import { armDeadline, type ScheduleDeadline } from "../primitives/deadline.js";
import {
  createCancellation,
  type CancellationSignal,
  type CancellationSource,
} from "../primitives/cancellation.js";
import type { InstallationRecord } from "../composition/installation.js";
import type { DougongError } from "../errors/dougong-error.js";
import { freezeAbortReason } from "../primitives/abort-reason.js";

type TransitionState =
  | { readonly phase: "request"; readonly controller: CancellationSource }
  | {
      readonly phase: "restoration";
      readonly controller: CancellationSource;
      readonly disarm: (() => void) | undefined;
    }
  | { readonly phase: "closed" };

export class ExecutionTransition {
  static readonly quarantineSettled = Symbol("quarantine settled");
  readonly phase: "starting" | "changing" | "stopping";
  readonly affected: ReadonlySet<InstallationRecord>;
  #cancellation: TransitionState;
  #interruption: Promise<DougongError> | undefined;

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

  get interruption() {
    return this.#interruption;
  }

  // The command keeps its own join. A shutdown deadline can end that wait before setup settles.
  interrupt(receipt: Promise<DougongError>) {
    this.#interruption = receipt;
    const finish = () => {
      const source = this.#cancellation;
      if (source.phase !== "closed") source.controller.abort(ExecutionTransition.quarantineSettled);
    };
    void receipt.then(finish, finish);
  }

  // Stop taking cancellation before publication can reenter the caller's controller.
  finishPreparation() {
    this.checkpoint();
    this.close();
  }

  // Reconstructing the old execution must not inherit the request that already cancelled its replacement.
  beginRestoration(schedule: ScheduleDeadline | undefined) {
    if (this.#cancellation.phase !== "request")
      throw new Error("Execution transition cannot begin restoration again");
    this.close();
    const controller = createCancellation();
    const disarm =
      schedule &&
      armDeadline(schedule, () => {
        controller.abort(
          freezeAbortReason(
            Object.assign(new Error("Restoration preparation timed out"), { name: "TimeoutError" }),
          ),
        );
      });
    this.#cancellation = { phase: "restoration", controller, disarm };
  }

  close() {
    const source = this.#cancellation;
    this.#cancellation = { phase: "closed" };
    if (source.phase === "request") source.controller[Symbol.dispose]();
    else if (source.phase === "restoration") source.disarm?.();
  }
}
