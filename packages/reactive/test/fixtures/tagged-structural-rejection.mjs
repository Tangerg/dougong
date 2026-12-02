// Runs in its own process so an unhandled rejection is observed rather than failing the runner.
import { assertSynchronous } from "../../../../tooling/internal/async-result.ts";

const pending = Promise.withResolvers();
const unhandled = [];
process.on("unhandledRejection", (error) => unhandled.push(error));
let thenCalls = 0;
const prototype = { [Symbol.toStringTag]: "Promise" };
const result = Object.create(prototype, {
  // oxlint-disable-next-line unicorn/no-thenable -- A tagged structural thenable must still be observed.
  then: {
    value(resolve, reject) {
      thenCalls++;
      return pending.promise.then(resolve, reject);
    },
  },
});
let rejected = false;
try {
  assertSynchronous(result, "synchronous result required");
} catch (error) {
  rejected = error instanceof TypeError && error.message === "synchronous result required";
}
pending.reject(new Error("original structural rejection"));
await new Promise((resolve) => setImmediate(resolve));
console.log(JSON.stringify({ rejected, thenCalls, unhandled: unhandled.length }));
