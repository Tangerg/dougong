// Runs in its own process: native EventTarget reports listener throws outside the caller.
import { registerHooks } from "node:module";

const abortSource = new URL("../../src/primitives/abort.ts", import.meta.url).href;
const resultSource = new URL("../../src/primitives/async-result.ts", import.meta.url).href;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === abortSource && specifier === "./async-result.js")
      return { url: resultSource, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});
const { onAbort } = await import(abortSource);

const unhandled = [];
process.on("unhandledRejection", (error) => unhandled.push(error));
const results = [];
for (const timing of ["already", "later"]) {
  for (const kind of ["promise", "decorated", "thenable", "throw"]) {
    const controller = new AbortController();
    const reason = new Error("cancellation requested");
    const failure = new Error("callback failed");
    const errors = [];
    const captureError = (error) => errors.push(error);
    process.on("uncaughtException", captureError);
    let calls = 0;
    let sameReason = false;
    let thenCalls = 0;
    let sameReceiver = true;
    const thenable = {
      // oxlint-disable-next-line unicorn/no-thenable -- An asynchronous abort callback may return a structural thenable.
      then(_resolve, reject) {
        thenCalls++;
        sameReceiver = this === thenable;
        reject(failure);
      },
    };
    if (timing === "already") controller.abort(reason);
    let detach;
    try {
      detach = onAbort(controller.signal, (received) => {
        calls++;
        sameReason = received === reason;
        if (kind === "throw") throw failure;
        if (kind === "thenable") return thenable;
        const result = Promise.reject(failure);
        // oxlint-disable-next-line unicorn/no-thenable -- The native receipt hides its public then.
        if (kind === "decorated") Object.defineProperty(result, "then", { value: undefined });
        return result;
      });
    } catch (error) {
      errors.push(error);
    }
    controller.abort(reason);
    controller.signal.dispatchEvent(new Event("abort"));
    detach?.();
    detach?.();
    await new Promise((resolve) => setImmediate(resolve));
    process.removeListener("uncaughtException", captureError);
    const [error] = errors;
    results.push({
      timing,
      kind,
      calls,
      sameReason,
      failureVisible:
        errors.length === 1 &&
        (kind === "throw"
          ? error === failure
          : error instanceof TypeError && error.message === "Abort listeners must be synchronous"),
      thenCalls,
      sameReceiver,
    });
  }
}
console.log(JSON.stringify({ results, unhandled: unhandled.length }));
