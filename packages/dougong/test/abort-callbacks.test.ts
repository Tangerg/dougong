import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

it("rejects asynchronous abort callbacks on both entry paths without losing their rejections", () => {
  const fixture = fileURLToPath(new URL("./fixtures/abort-callbacks.mjs", import.meta.url));
  // An isolated process observes unhandled rejections without failing the test runner.
  const output = execFileSync(process.execPath, [fixture], { encoding: "utf8", timeout: 5_000 });
  expect(JSON.parse(output)).toEqual({
    results: ["already", "later"].flatMap((timing) =>
      ["promise", "thenable", "throw"].map((kind) => ({
        timing,
        kind,
        calls: 1,
        sameReason: true,
        failureVisible: true,
        thenCalls: kind === "thenable" ? 1 : 0,
        sameReceiver: true,
      })),
    ),
    unhandled: 0,
  });
});
