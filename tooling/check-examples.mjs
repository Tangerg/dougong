import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

function run(command) {
  const output = execFileSync("pnpm", ["--silent", "run", command], {
    cwd: new URL("../examples/", import.meta.url),
    encoding: "utf8",
  });
  process.stdout.write(output);
  return output;
}

const chapters = run("example");
assert.match(chapters, /Stage 1 · Atoms/);
assert.match(chapters, /Stage 3 · Applications/);
assert.match(chapters, /12  Module-graph invalidation/);

const benchmark = run("benchmark");
assert.match(benchmark, /independent topology:/);
assert.match(benchmark, /dependency chain:/);
assert.match(benchmark, /\d+ empty Group create\/remove pairs:/);
assert.match(benchmark, /\d+ empty Group create\/remove pairs with diagnostics:/);
assert.match(benchmark, /child Lifetimes, one listener each:/);
assert.match(benchmark, /nested Lifetimes, one listener each:/);
assert.match(benchmark, /observed borrows with \d+ children and \d+ cleanups:/);
assert.match(benchmark, /cached reads of \d+ inputs after unrelated writes:/);
assert.match(benchmark, /updates to one of \d+ contributions:/);
