// Observe the independent failure reported by a listener without terminating the test runner.
import { setImmediate } from "node:timers/promises";
import { registerHooks } from "node:module";

const primitives = new URL("../../src/primitives/", import.meta.url);
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.startsWith(primitives.href) && specifier.endsWith(".js"))
      return { url: new URL(specifier.slice(0, -3) + ".ts", primitives).href, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});
const { createCancellation } = await import(new URL("cancellation.ts", primitives));

const unhandled = [];
process.on("unhandledRejection", (error) => unhandled.push(error));
const results = [];
for (const timing of ["already", "later"]) {
  for (const kind of ["promise", "decorated", "thenable", "throw"]) {
    const controller = createCancellation();
    const reason = new Error("cancellation requested");
    const failure = new Error("callback failed");
    const errors = [];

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
      detach = controller.signal.onAbort((received) => {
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
    controller.abort(new Error("already cancelled"));
    detach?.[Symbol.dispose]();
    detach?.[Symbol.dispose]();
    await setImmediate();
    if (timing === "later" && unhandled.length) errors.push(unhandled.shift());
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
