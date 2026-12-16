import { assertSynchronous } from "./async-result.js";
import { captureSynchronousDisposer } from "./disposal-runtime.js";

export type ScheduleDeadline = (expire: () => void) => Disposable;

// A scheduler can retain its callback after cancelling the alarm. Revocation also releases the owner.
export function armDeadline(schedule: ScheduleDeadline, expire: () => void): () => void {
  let pending: (() => void) | undefined = expire;
  try {
    const alarm = schedule(() => {
      const notify = pending;
      pending = undefined;
      notify?.();
    });
    assertSynchronous(alarm, "Deadline scheduling must be synchronous");
    const dispose = captureSynchronousDisposer(
      alarm,
      "Deadline scheduler must return a Disposable",
    );
    return () => {
      pending = undefined;
      dispose();
    };
  } catch (error) {
    pending = undefined;
    throw error;
  }
}
