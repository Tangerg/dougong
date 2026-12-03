import { expect, it } from "vitest";
import { executeRelease, releaseTestTimeout } from "./release-fixture.mjs";

it(
  "reports the stalled release phase when a timed-out child handles SIGTERM and exits successfully",
  async () => {
    const failure = await executeRelease(
      [
        "-e",
        `process.on("SIGTERM", () => process.exit(0));
         process.stdout.write("ready\\n");
         process.stderr.write("still running\\n");
         setInterval(() => {}, 1000);`,
      ],
      { stage: "resume", cwd: process.cwd(), env: process.env },
    ).catch((error) => error);

    expect(failure).toBeInstanceOf(Error);
    expect(failure.message).toContain("timed out after 10000 ms");
    expect(failure.message).toContain('"stage": "resume"');
    expect(failure.message).toContain('"stdout": "ready\\n"');
    expect(failure.message).toContain('"stderr": "still running\\n"');
    expect(failure).toMatchObject({
      stage: "resume",
      code: 0,
      status: 0,
      signal: null,
      killed: true,
      timeoutMilliseconds: 10_000,
      stdout: "ready\n",
      stderr: "still running\n",
    });
  },
  releaseTestTimeout,
);
