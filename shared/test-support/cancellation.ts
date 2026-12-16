import { createCancellation, type CancellationSignal } from "dougong";

export function cancelledSignal(reason?: unknown) {
  const cancellation = createCancellation();
  cancellation.abort(reason);
  return cancellation.signal;
}

export function trackSubscriptions(source: CancellationSignal) {
  const listeners = new Set<unknown>();
  const signal: CancellationSignal = {
    get aborted() {
      return source.aborted;
    },
    get reason() {
      return source.reason;
    },
    throwIfAborted: source.throwIfAborted,
    onAbort(listener) {
      listeners.add(listener);
      const subscription = source.onAbort((reason) => {
        listeners.delete(listener);
        return listener(reason);
      });
      return {
        [Symbol.dispose]() {
          listeners.delete(listener);
          subscription[Symbol.dispose]();
        },
      };
    },
  };
  return { signal, listeners };
}
