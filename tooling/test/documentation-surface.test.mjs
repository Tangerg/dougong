import { expect, it } from "vitest";
import { inspectDocumentation } from "../architecture/documentation-surface.mjs";

it("requires documentation for every built public entrypoint in both languages", async () => {
  const { failures } = await inspectDocumentation(
    new Map([
      ["dougong/undocumented", { values: ["newExport"], types: [] }],
      ["dougong/advanced", { values: ["SnapshotPublisher", "undocumentedExport"], types: [] }],
    ]),
  );
  expect(failures).toEqual([
    "dougong/undocumented: no public documentation pages assigned",
    "dougong/advanced: Chinese documentation omits public export 'undocumentedExport'",
    "dougong/advanced: English documentation omits public export 'undocumentedExport'",
  ]);
}, 15_000);
