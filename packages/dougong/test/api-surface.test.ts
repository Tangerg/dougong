import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import * as core from "../src/index";

describe("public API surface", () => {
  it("captures structured error context as data without retaining custom resources", () => {
    const path = ["consumer", "provider"];
    const error = new core.DougongError("SERVICE_CYCLE", "cycle", {
      details: {
        outcome: "rejected",
        installation: "consumer",
        contract: "value",
        dependencyPath: path,
        stateRevision: 3,
        expectedRevision: 2,
      },
    });
    path[0] = "changed";
    const recorded = new core.RecordedFailure(error);
    expect(recorded.snapshot.details).toEqual({
      outcome: "rejected",
      installation: "consumer",
      contract: "value",
      dependencyPath: ["consumer", "provider"],
      stateRevision: 3,
      expectedRevision: 2,
    });
    expect(Object.isFrozen(recorded.snapshot.details)).toBe(true);
    const hostile = Object.assign(new Error("context"), {
      details: {
        outcome: "wrong",
        phase: "x".repeat(300),
        stateRevision: -1,
        expectedRevision: NaN,
        contract: {},
        installation: 3,
        retained: new Map(),
        dependencyPath: Array(40).fill("node"),
        affectedInstallations: ["one", {}, 4],
      },
    });
    const snapshot = new core.RecordedFailure(hostile).snapshot;
    expect(snapshot.details).toEqual({
      phase: "x".repeat(300),
      dependencyPath: Array(40).fill("node"),
    });
  });
  it("retains the identity and diagnostic fields of native errors from another realm", () => {
    const reason: unknown = runInNewContext(
      'new RangeError("outside range", { cause: new Error("outside cause") })',
    );
    expect(core.isError(reason)).toBe(true);
    expect(new core.RecordedFailure(reason).snapshot).toMatchObject({
      name: "RangeError",
      message: "outside range",
      cause: { name: "Error", message: "outside cause" },
    });
    expect(core.isError({ [Symbol.toStringTag]: "Error" })).toBe(false);
  });

  it("records suppression by its stored failure pair even under a domain name", () => {
    const failure = Object.assign(new Error("teardown"), {
      name: "TeardownError",
      error: new Error("cleanup"),
      suppressed: undefined,
    });
    const snapshot = new core.RecordedFailure(failure).snapshot;
    expect(snapshot).toMatchObject({
      name: "TeardownError",
      error: { message: "cleanup" },
      suppressed: { name: "NonError", message: "undefined" },
    });
    const ordinary = Object.assign(new Error("ordinary"), { name: "SuppressedError" });
    expect(new core.RecordedFailure(ordinary).snapshot).not.toHaveProperty("suppressed");
  });

  it.each(["error", "suppressed"] as const)(
    "omits an unpaired %s field from suppression diagnostics",
    (field) => {
      const failure = Object.assign(new Error("ordinary"), { [field]: new Error("unpaired") });
      const snapshot = new core.RecordedFailure(failure).snapshot;
      expect(snapshot).not.toHaveProperty("error");
      expect(snapshot).not.toHaveProperty("suppressed");
    },
  );

  it("records terminal diagnostics without claiming the original error class", () => {
    const retained = { payload: "application state" };
    const original = new core.DougongError("TEST_FAILURE", "failed", { cause: retained });
    original.name = "SpecializedError";
    const recorded = new core.RecordedFailure(original);
    expect(Object.isFrozen(recorded)).toBe(true);
    expect(Object.isFrozen(recorded.snapshot)).toBe(true);
    expect(recorded).toMatchObject({
      name: "RecordedFailure",
      message: "failed",
      code: "TEST_FAILURE",
    });
    expect(recorded).not.toBeInstanceOf(core.DougongError);
    expect(recorded.snapshot).toMatchObject({
      name: "SpecializedError",
      message: "failed",
      code: "TEST_FAILURE",
      cause: { name: "NonError", message: "Non-Error object omitted" },
    });
    expect(recorded.snapshot.stack).toBe(original.stack);
    expect(recorded).not.toHaveProperty("cause");
    expect(new core.RecordedFailure(recorded).snapshot).toBe(recorded.snapshot);
    expect(new core.RecordedFailure(null).snapshot).toEqual({ name: "NonError", message: "null" });
  });

  it("records errors that inherit a RecordedFailure prototype without trusting their payload", () => {
    const payload = { name: "ForgedFailure", message: "mutable snapshot", owner: {} };
    const original = new Error("actual failure", { cause: payload.owner });
    Object.setPrototypeOf(original, core.RecordedFailure.prototype);
    Object.defineProperty(original, "snapshot", { value: payload, enumerable: true });
    const recorded = new core.RecordedFailure(original);
    payload.message = "changed later";
    expect(recorded.snapshot).toMatchObject({
      name: "Error",
      message: "actual failure",
      cause: { name: "NonError", message: "Non-Error object omitted" },
    });
    expect(recorded.snapshot).not.toBe(payload);
    expect(recorded.snapshot).not.toHaveProperty("owner");
    expect(Object.isFrozen(recorded.snapshot)).toBe(true);
  });

  it("records aggregate causes, validation issues and circular chains", () => {
    const configuration = new core.ConfigurationValidationError([
      { message: "expected integer", path: [{ key: "port" }] },
    ]);
    const aggregate = new AggregateError([configuration, new TypeError("secondary")], "startup", {
      cause: new Error("root"),
    });
    const snapshot = new core.RecordedFailure(aggregate).snapshot;
    expect(snapshot.cause?.message).toBe("root");
    expect(snapshot.errors?.[0]).toMatchObject({
      code: "CONFIGURATION_INVALID",
      issues: [{ message: "expected integer", path: ["port"] }],
    });
    expect(snapshot.errors?.[1]?.name).toBe("TypeError");
    const cyclic = new Error("cyclic");
    cyclic.cause = cyclic;
    expect(new core.RecordedFailure(cyclic).snapshot.cause).toMatchObject({
      name: "Error",
      message: "cyclic",
      repeated: true,
    });
  });

  it("keeps a deep cause chain serializable and marks where capture stopped", () => {
    let error = new Error("root");
    for (let index = 0; index < 12000; index++) {
      error = Object.assign(new Error("level", { cause: error }), { stack: "loader" });
    }
    const root = core.RecordedFailure.capture(error);
    expect(root.truncated).toBe(true);
    let snapshot = JSON.parse(JSON.stringify(root)) as core.ErrorSnapshot;
    expect(snapshot.cause?.message).toBe("level");
    while (snapshot.cause) snapshot = snapshot.cause;
    expect(snapshot.name).toBe("OmittedError");
  });

  it("expands a shared error only once across the serialized tree", () => {
    const leaf = new TypeError("initial attempt failed");
    let reason: Error = leaf;
    for (let level = 0; level < 14; level++)
      reason = Object.assign(new AggregateError([reason, reason], "layer"), { stack: "trace" });
    const root = core.RecordedFailure.capture(new Error("attempt", { cause: reason }));
    expect(root.truncated).toBeUndefined();
    expect(JSON.stringify(root).length).toBeLessThan(10000);
    let branch = root.cause!;
    for (let level = 0; level < 14; level++) {
      const [first, repeated] = branch.errors!;
      expect(repeated).toEqual({ name: first!.name, message: first!.message, repeated: true });
      branch = first!;
    }
    expect(branch).toMatchObject({ name: "TypeError", message: leaf.message });
  });

  it("charges nested records, sparse lists and producer fields to the same capture", () => {
    const large = "x".repeat(100000);
    const first = new core.RecordedFailure(
      Object.assign(new Error("inner"), {
        stack: "s",
        [core.RecordedFailure.fields]: { body: large },
      }),
    );
    const source = Object.assign(new Error("outer", { cause: first }), {
      stack: large,
      [core.RecordedFailure.fields]: { tags: ["second"] },
    });
    const snapshot = core.RecordedFailure.capture(source);
    expect(first.snapshot.truncated).toBe(true);
    expect(snapshot.truncated).toBe(true);
    expect(snapshot.cause?.fields?.body?.length).toBeGreaterThan(0);
    expect(snapshot.fields).toBeUndefined();
    expect(JSON.stringify(snapshot).length).toBeLessThan(67000);
    const issues = Array.from({ length: 2000 }, () => ({ message: "invalid", path: ["item"] }));
    const validation = new core.ConfigurationValidationError(issues);
    const diagnostic = core.RecordedFailure.capture(validation);
    expect(diagnostic.truncated).toBe(true);
    expect(diagnostic.issues!.length).toBeGreaterThan(0);
    expect(diagnostic.issues!.length).toBeLessThan(issues.length);
    expect(validation.issues).toHaveLength(issues.length);
    const sparse = new AggregateError([], "sparse");
    sparse.errors.length = 100000;
    expect(core.RecordedFailure.capture(sparse).errors!.length).toBeLessThan(256);
  });

  it("preserves exact UTF-16 data when detaching diagnostic text", () => {
    const units = "\uFEFF\uD800A😀\uDC00";
    const source = Object.assign(new Error(units.repeat(20000)), {
      [core.RecordedFailure.fields]: { [units]: units },
      stack: "",
    });
    const snapshot = core.RecordedFailure.capture(source);
    expect(snapshot.truncated).toBe(true);
    expect(snapshot.message).toBe(source.message.slice(0, snapshot.message.length));
    const fields = core.RecordedFailure.capture(
      Object.assign(new Error(units), {
        [core.RecordedFailure.fields]: { [units]: units },
        stack: "",
      }),
    ).fields;
    expect(fields).toEqual({ [units]: units });
  });

  it("keeps both failures when a resource throws while unwinding another failure", () => {
    let failure: unknown;
    try {
      using resource = {
        [Symbol.dispose]() {
          throw new Error("release failed");
        },
      };
      void resource;
      throw new TypeError("request failed");
    } catch (error) {
      failure = error;
    }
    const recorded = new core.RecordedFailure(failure);
    expect(recorded.snapshot).toMatchObject({
      name: "SuppressedError",
      error: { message: "release failed" },
      suppressed: { name: "TypeError", message: "request failed" },
    });
    expect(
      new core.RecordedFailure(new Error("outer", { cause: recorded })).snapshot.cause,
    ).toEqual(recorded.snapshot);
  });

  it.each(["configuration", "external"])(
    "preserves %s validation property keys in JSON diagnostics",
    (source) => {
      const keys = [NaN, Infinity, -Infinity, 0, -2, 1.5, "field", Symbol("field")];
      const issues = [
        { message: "direct path", path: [...keys] },
        { message: "wrapped path", path: keys.map((key) => ({ key })) },
      ];
      const failure =
        source === "configuration"
          ? new core.ConfigurationValidationError(issues)
          : Object.assign(new Error("external validation"), { issues });
      const snapshot = new core.RecordedFailure(failure).snapshot;
      const expectedPath = ["NaN", "Infinity", "-Infinity", 0, -2, 1.5, "field", "Symbol(field)"];
      const expectedIssues = issues.map(({ message }) => ({ message, path: expectedPath }));

      expect(JSON.parse(JSON.stringify(snapshot)).issues).toEqual(expectedIssues);
      expect(snapshot.issues).toEqual(expectedIssues);
      expect(failure.issues).toEqual(source === "configuration" ? expectedIssues : issues);
      expect(Object.isFrozen(snapshot.issues)).toBe(true);
      for (const issue of snapshot.issues!) expect(Object.isFrozen(issue.path)).toBe(true);
    },
  );

  it("records fields declared by their producer and preserves them when nested", () => {
    const tags = ["x".repeat(300), "blue"];
    const unrelated = Object.assign(new Error("ordinary failure"), {
      subject: "private",
      tags,
      [Symbol.for("dougong.RecordedFailure.fields")]: { subject: "unpublished" },
    });
    const error = Object.assign(new Error("invalid delivery", { cause: unrelated }), {
      [core.RecordedFailure.fields]: { subject: "revision-1", tags, resource: {} },
    });
    const recorded = new core.RecordedFailure(error);
    expect(recorded.snapshot.cause).not.toHaveProperty("fields");
    tags.pop();
    expect(recorded.snapshot.fields).toEqual({
      subject: "revision-1",
      tags: ["x".repeat(300), "blue"],
    });
    expect(Object.isFrozen(recorded.snapshot.fields?.tags)).toBe(true);
    expect(
      new core.RecordedFailure(new Error("outer", { cause: recorded })).snapshot.cause,
    ).toEqual(recorded.snapshot);
  });

  it("validates structured error identity at the JavaScript boundary", () => {
    expect(() => new core.DougongError("" as never, "failed")).toThrowError(
      new TypeError("DougongError code must be a non-empty string"),
    );
    expect(() => new core.DougongError(" TEST " as never, "failed")).toThrowError(
      new TypeError("DougongError code cannot start or end with whitespace"),
    );
    expect(() => new core.DougongError("TEST", null as never)).toThrowError(
      new TypeError("DougongError message must be a string"),
    );
  });

  it("owns the exact validation issue fields that it accepted", () => {
    let messageReads = 0;
    let pathReads = 0;
    const payload = { retained: "application state" };
    const issue = Object.defineProperties(
      { message: "unused", path: ["unused"] },
      {
        message: {
          get: () => (messageReads++ === 0 ? "expected value" : payload),
        },
        path: {
          get: () => (pathReads++ === 0 ? ["original"] : ["changed"]),
        },
      },
    );
    const failure = new core.ConfigurationValidationError([issue]);
    expect(failure.issues).toEqual([{ message: "expected value", path: ["original"] }]);
    expect(failure.message).toBe("Invalid Plugin configuration:\n  - expected value");
  });

  it("keeps installation identity and status under the Host's control", async () => {
    const plugin = core.definePlugin({ name: "surface.plugin", setup() {} });
    await using host = core.createHost();
    const initial = host.change();
    initial.install("installed", { plugin });
    await host.apply(await host.plan(initial));
    const installation = host.installation("installed")!;
    expect(Reflect.set(installation, "id", "other")).toBe(false);
    expect(Reflect.defineProperty(installation, "status", { value: "running" })).toBe(false);
    expect(installation.status).toBe("stopped");
    await host.start();
    expect(host.installation("installed")).toBe(installation);
    expect(installation.status).toBe("running");
  });
});

it.each([
  { extra: new Map() },
  { outcome: "unknown" },
  { phase: { label: "mutable" } },
  { stateRevision: -1 },
  { expectedRevision: 1.5 },
  { dependencyPath: [{ id: "mutable" }] },
  { affectedInstallations: ["one", 2] },
])("rejects invalid structured error details instead of retaining malformed data", (details) => {
  expect(() => new core.DougongError("FAILED", "failed", { details: details as never })).toThrow(
    TypeError,
  );
});

it("keeps complete declared details in their recorded projection", () => {
  const phase = "p".repeat(300);
  const affectedInstallations = Array.from({ length: 40 }, (_, index) => String(index));
  const failure = new core.DougongError("FAILED", "failed", {
    details: { phase, affectedInstallations },
  });
  affectedInstallations.length = 0;
  expect(failure.details.phase).toBe(phase);
  expect(failure.details.affectedInstallations).toHaveLength(40);
  const recorded = new core.RecordedFailure(failure);
  expect(recorded.snapshot.details?.phase).toBe(phase);
  expect(recorded.snapshot.details?.affectedInstallations).toHaveLength(40);
});

it("preserves the diagnostic tree of a failure nested by another owner", () => {
  const cause = new core.DougongError("PLUGIN_FAILURE", "deferred operation failed", {
    cause: new TypeError("root"),
    details: { phase: "prepare", installation: "worker" },
  });
  const first = new core.RecordedFailure(cause);
  const second = new core.RecordedFailure(new AggregateError([first], "shutdown"));
  expect(second.snapshot.errors).toEqual([first.snapshot]);
  const wrapped = new core.RecordedFailure(new Error("outer", { cause: first }));
  expect(wrapped.snapshot.cause).toEqual(first.snapshot);
});
