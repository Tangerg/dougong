import { assertSynchronous } from "./async-result.js";
import { captureSynchronousDisposer } from "./disposal-runtime.js";

export type ScheduleDeadline = (expire: () => void) => Disposable;

// A scheduler can retain its callback after cancelling the alarm. Revocation also releases the owner.
export function armDeadline(schedule: ScheduleDeadline, expire: () => void): () => void {
  // Inline expiry is provisional until registration yields a valid disarm handle.
  let pending: "registering" | (() => void) | undefined = "registering";
  try {
    const alarm = schedule(() => {
      const notify = pending;
      pending = undefined;
      if (typeof notify === "function") notify();
    });
    assertSynchronous(alarm, "Deadline scheduling must be synchronous");
    const dispose = captureSynchronousDisposer(
      alarm,
      "Deadline scheduler must return a Disposable",
    );
    if (pending === "registering") pending = expire;
    else expire();
    return () => {
      pending = undefined;
      dispose();
    };
  } catch (error) {
    pending = undefined;
    throw error;
  }
}
