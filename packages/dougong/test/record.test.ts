import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { capturePlainRecord } from "../src/advanced";

describe("capturePlainRecord", () => {
  it("uses TypeError for ordinary caller mistakes", () => {
    expect(() => capturePlainRecord([], "Options")).toThrowError(
      new TypeError("Options must be a plain record"),
    );
  });

  it("accepts plain records from another realm and rejects other objects", () => {
    const foreign = runInNewContext("({ name: 'foreign' })") as object;
    expect(capturePlainRecord(foreign, "Options")).toEqual({ name: "foreign" });
    expect(capturePlainRecord(Object.create(null), "Options")).toEqual({});
    for (const value of [new (class Options {})(), new Date(0), new Map(), null, "text"]) {
      expect(() => capturePlainRecord(value, "Options")).toThrow(
        new TypeError("Options must be a plain record"),
      );
    }
  });

  it("lets a higher layer preserve its public error taxonomy", () => {
    class BoundaryError extends Error {}

    expect(() =>
      capturePlainRecord({ unexpected: true }, "Options", {
        fields: new Set(["expected"]),
        createError: (message) => new BoundaryError(message),
      }),
    ).toThrowError(new BoundaryError("Options: unknown field 'unexpected'"));
  });

  it("owns the captured fields while leaving opaque values with their callers", () => {
    const payload = { current: 1 };
    const input = { name: "original", payload };
    const declaration = capturePlainRecord(input, "Options");
    input.name = "replacement";

    expect(declaration.name).toBe("original");
    expect(declaration.payload).toBe(payload);
    expect(Object.isFrozen(declaration)).toBe(true);
    expect(Object.isFrozen(payload)).toBe(false);
    expect(Object.getPrototypeOf(declaration)).toBeNull();
  });
});
