import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

it("detects and repairs drift in a package's copy of a shared primitive", () => {
  const root = mkdtempSync(join(tmpdir(), "dougong-generated-internal-"));
  try {
    mkdirSync(join(root, "tooling"));
    for (const file of ["internal", "generate-internal.mjs"]) {
      cpSync(new URL(`../${file}`, import.meta.url), join(root, "tooling", file), {
        recursive: true,
      });
    }
    mkdirSync(join(root, "packages/dougong/src/primitives"), { recursive: true });
    mkdirSync(join(root, "packages/reactive/src"), { recursive: true });
    const generate = (...commandArguments) => {
      const result = spawnSync(
        process.execPath,
        [join(root, "tooling/generate-internal.mjs"), ...commandArguments],
        { encoding: "utf8" },
      );
      if (result.error) throw result.error;
      return result;
    };
    expect(generate().status).toBe(0);
    const copy = join(root, "packages/reactive/src/abort.ts");
    const generated = readFileSync(copy, "utf8");
    writeFileSync(copy, `${generated}\nexport const drift = true;\n`);
    const checked = generate("--check");
    expect(checked.status).toBe(1);
    expect(checked.stderr).toContain("packages/reactive/src/abort.ts");
    expect(generate().status).toBe(0);
    expect(readFileSync(copy, "utf8")).toBe(generated);
    expect(generate("--check").status).toBe(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
