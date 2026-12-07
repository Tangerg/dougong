import { DougongError } from "dougong";
import { describe, expect, it, vi } from "vitest";
import { expectFailure } from "../src/example";
import { runAllExamples } from "../src/suite";

describe("the learning path", () => {
  it("propagates unexpected failures and rejects accidental success in failure demonstrations", async () => {
    const unrelated = new DougongError("HOST_QUARANTINED", "cleanup failed");
    await expect(expectFailure("TRANSITION_FAILED", () => Promise.reject(unrelated))).rejects.toBe(
      unrelated,
    );
    await expect(expectFailure("MODULE_LOAD_FAILED", () => undefined)).rejects.toThrow(
      "Expected the example operation to fail with MODULE_LOAD_FAILED",
    );
  });

  it("teaches every concept exactly once and explains what each chapter observed", async () => {
    const results = await runAllExamples();

    const concepts = results.flatMap((result) => [...result.introduces]);
    expect(new Set(concepts).size).toBe(concepts.length);

    for (const result of results) {
      expect(result.introduces.length, `${result.id} must add something new`).toBeGreaterThan(0);
      expect(result.facts.length, `${result.id} must explain what it observed`).toBeGreaterThan(1);
    }
  });

  it("keeps each chapter's protected semantics observable", async () => {
    const facts = new Map(
      (await runAllExamples()).map((result) => [result.id, result.facts.join("\n")]),
    );

    expect(facts.get("03")).toContain("cancel:session-watcher → close:session");
    expect(facts.get("03")).toContain("cancel:editor-watcher → close:window → close:index");

    expect(facts.get("04")).toContain("produced 1 rebuild, not two");
    expect(facts.get("04")).toContain("2 opened, 2 closed");

    expect(facts.get("05")).toContain("configuration schema 'unavailable', with 0 setup calls");
    expect(facts.get("05")).toContain("capacity must be a positive integer");
    expect(facts.get("05")).toContain("capacity 128 → 128");
    expect(facts.get("05")).toContain("started 1 time and was released 1 time");
    expect(facts.get("05")).toContain("AUDIT published = false");

    expect(facts.get("06")).toContain("ALPHA_STORE available = false");
    expect(facts.get("06")).toContain("/beta kept serving version 2");

    expect(facts.get("07")).toContain("tasks 1 → 0, with the plugin still active");
    expect(facts.get("07")).toContain("retaining 2 declarations and 0 live Lifetime references");

    expect(facts.get("08")).toContain(
      "ExtensionPoint held 0 executable commands; loading published 1",
    );

    expect(facts.get("08")).toContain(
      "Action 'remote.run' supplied the title 'Run remote command' and the contribution 'platform:commands%2Fexamples.platform.remote-command/remote.run'; its event 'command:remote.run' loaded the Artifact",
    );

    expect(facts.get("09")).toContain(
      "Replacing playback aborted 1 late playback completion before it could publish a track",
    );

    expect(facts.get("09")).not.toContain("remote:superseded");

    expect(facts.get("10")).toContain("panel now 'Files'");
    expect(facts.get("10")).toContain("its panel view reports LIFETIME_DISPOSED");
    expect(facts.get("11")).toContain("The missing module caused MODULE_LOAD_FAILED");
    expect(facts.get("11")).toContain("running service remained 'hello-v1'");

    expect(facts.get("12")).toContain(
      "Affected Registrations were examples.hot-module-replacement.outline, examples.hot-module-replacement.search",
    );
    expect(facts.get("12")).toContain("saw 1 committed snapshot for two Registration updates");
  });
});

describe("the command entries", () => {
  it("stay executable and print the path in stages", async () => {
    const consoleLog = vi.spyOn(console, "log").mockImplementation(() => undefined);

    await import("../src/run");
    const printed = consoleLog.mock.calls.map(([message]) => String(message));
    expect(printed.some((line) => line.includes("Stage 1 · Atoms"))).toBe(true);
    expect(printed.some((line) => line.includes("Stage 3 · Applications"))).toBe(true);
    expect(printed.some((line) => line.includes("12  Module-graph invalidation"))).toBe(true);

    consoleLog.mockClear();
    await import("../src/benchmark");
    expect(consoleLog).toHaveBeenCalledWith(expect.stringContaining("independent topology:"));
    expect(consoleLog).toHaveBeenCalledWith(expect.stringContaining("dependency chain:"));
  });
});
