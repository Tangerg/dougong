import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { executeRelease, releaseTestTimeout } from "./release-fixture.mjs";

const fixture = fileURLToPath(new URL("./fixtures/manifest-restoration.mjs", import.meta.url));
it.each([
  ["source query fails", 1, expect.stringContaining("restor")],
  ["manifest write fails", 1, expect.stringContaining("restor")],
  ["checkout moves", 1, expect.stringContaining("Checkout moved")],
  ["callers join in-flight restoration", 0, ""],
  ["a running command delays restoration", 0, ""],
  ["another replacement attempts to claim the manifests", 0, ""],
  ["Git takes ownership", 0, ""],
])(
  "preserves manifest ownership when %s",
  async (scenario, status, stderr) => {
    using workspace = mkdtempDisposableSync(join(tmpdir(), "dougong-manifest-restoration-test-"));
    const result = await executeRelease([fixture, scenario], {
      cwd: workspace.path,
      env: { ...process.env, PATH: "" },
    });
    expect(result).toMatchObject({
      status,
      stdout: expect.stringContaining("Manifest restoration verified"),
      stderr,
    });
  },
  releaseTestTimeout,
);
