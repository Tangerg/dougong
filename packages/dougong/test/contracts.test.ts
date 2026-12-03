import { describe, expect, it } from "vitest";
import { definePlugin } from "../src/composition/plugin";
import {
  captureContract,
  event,
  extensionPoint,
  optional,
  service,
} from "../src/contracts/contracts";

describe("Contract identity", () => {
  it.each([
    ["service", service],
    ["event", event],
    ["extensionPoint", extensionPoint],
  ] as const)("rejects a blank %s id", (_kind, factory) => {
    expect(() => factory("")).toThrowError(new TypeError("Contract id must be a non-empty string"));
    expect(() => factory("   ")).toThrowError(
      new TypeError("Contract id must be a non-empty string"),
    );
    expect(() => factory(undefined as never)).toThrowError(
      new TypeError("Contract id must be a non-empty string"),
    );
  });

  it.each([
    ["service", service],
    ["event", event],
    ["extensionPoint", extensionPoint],
  ] as const)("rejects a padded %s id rather than trimming it", (_kind, factory) => {
    expect(() => factory(" app/theme ")).toThrowError(
      new TypeError("Contract id cannot start or end with whitespace"),
    );
  });

  it("freezes tokens so an id or kind cannot be repointed after declaration", () => {
    const token = service<string>("contract/frozen");

    expect(Object.isFrozen(token)).toBe(true);
    expect(Object.keys(token)).toEqual(["id", "kind"]);
  });

  it("wraps rather than flags, so the optional form is a distinct value", () => {
    const token = service<string>("contract/optional-wrap");
    const relaxed = optional(token);

    expect(relaxed).not.toBe(token);
    expect(relaxed.service).toEqual(token);
    expect(Object.isFrozen(relaxed.service)).toBe(true);
    expect(token.kind).toBe("service");
    expect(() => optional(event("contract/not-a-service") as never)).toThrowError(
      new TypeError("optional() expects a Service"),
    );
  });
});

describe("Contract validation", () => {
  it.each([
    ["service", event("contract/not-service"), "Expected a Service"],
    ["extensionPoint", service("contract/not-point"), "Expected an ExtensionPoint"],
    ["event", extensionPoint("contract/not-event"), "Expected an Event"],
  ] as const)("describes an expected %s precisely", (kind, value, message) => {
    expect(() => captureContract(value, kind)).toThrowError(new TypeError(message));
  });

  it("describes the expected kind for input that is not a Contract", () => {
    expect(() => captureContract(null, "service")).toThrowError(
      new TypeError("Expected a Service"),
    );
  });

  it("reads only the selected requirement variant when capturing a plugin", () => {
    const token = service<number>("contract/reader");
    const reads: string[] = [];
    const input = {
      ...token,
      get kind() {
        reads.push("kind");
        return token.kind;
      },
      get id() {
        reads.push("id");
        return token.id;
      },
      get service() {
        reads.push("service");
        return token;
      },
    };

    const plugin = definePlugin({ name: "reader", requires: { input }, setup() {} });
    expect(plugin.requires?.input).toEqual({ id: token.id, kind: token.kind });
    expect(reads).toEqual(["kind", "id"]);
  });

  it("captures only the identity of a structural Contract", () => {
    const captured = captureContract(
      { id: "contract/labelled", kind: "service" as const, label: "Labelled" },
      "service",
    );
    expect(captured).toEqual({ id: "contract/labelled", kind: "service" });
  });
});
