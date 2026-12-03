import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
const check = process.argv.includes("--check");
// Core and Reactive stay independent packages, so each ships its own copy of these primitives.
const destinations = { dougong: "src/primitives", reactive: "src" };
const sources = readdirSync(new URL("tooling/internal/", root)).filter((name) =>
  name.endsWith(".ts"),
);
for (const filename of sources) {
  const source = readFileSync(new URL(`tooling/internal/${filename}`, root), "utf8");
  const generated =
    `// Generated from tooling/internal/${filename}. Run pnpm generate:internal.\n` + source;
  for (const [name, directory] of Object.entries(destinations)) {
    const target = new URL(`packages/${name}/${directory}/${filename}`, root);
    let existing;
    try {
      existing = readFileSync(target, "utf8");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    if (existing === generated) continue;
    if (check) throw new Error(`${fileURLToPath(target)} differs from its authoritative source`);
    writeFileSync(target, generated);
  }
}
