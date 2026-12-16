// Generated from shared/runtime-primitives/cancellation-signal.ts.
import type { SynchronousResult } from "./async-result.js";

export interface CancellationSignal {
  readonly aborted: boolean;
  readonly reason: unknown;
  readonly throwIfAborted: () => void;
  readonly onAbort: <Result>(
    listener: (reason: unknown) => SynchronousResult<Result>,
  ) => Disposable;
}
