// Runs in its own process so an unhandled rejection is observed rather than failing the runner.
import { assertSynchronous } from "../../../../tooling/internal/async-result.ts";

const unhandled = [];
process.on("unhandledRejection", (error) => unhandled.push(error));
let rejected = 0;
for (const throwing of [false, true]) {
  const pending = Promise.withResolvers();
  Object.defineProperty(
    pending.promise,
    // oxlint-disable-next-line unicorn/no-thenable -- A decorated native Promise must still be observed.
    "then",
    throwing
      ? {
          get() {
            throw new Error("public getter failure");
          },
        }
      : { value: undefined },
  );
  try {
    assertSynchronous(pending.promise, "synchronous result required");
  } catch (error) {
    if (error instanceof TypeError) rejected++;
    else throw error;
  }
  pending.reject(new Error("original native rejection"));
}
await new Promise((resolve) => setImmediate(resolve));
console.log(JSON.stringify({ rejected, unhandled: unhandled.length }));
