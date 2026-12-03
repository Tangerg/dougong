import { expect, it } from "vitest";
import { definePlugin, event, optional, service } from "../src";

it("rejects empty and padded contract identities at declaration", () => {
  expect(() => service(" ")).toThrow(TypeError);
  expect(() => service(" app/theme ")).toThrow(TypeError);
});

it("keeps the shared service identity when a consumer makes its requirement optional", () => {
  const token = service<string>("app/theme");
  const requirement = optional(token);

  expect(Reflect.set(token, "id", "app/other")).toBe(false);
  expect(requirement.service).toEqual(token);
  expect(token.kind).toBe("service");
  expect(() => optional(event("app/changed") as never)).toThrow(TypeError);
});

it("captures a service declaration without retaining or reading application-only fields", () => {
  const token = service<number>("app/reader");
  const input = {
    ...token,
    label: "Reader",
    get service(): never {
      throw new Error("Only optional requirements have a service");
    },
  };
  const plugin = definePlugin({ name: "reader", requires: { input }, setup() {} });
  expect(plugin.requires?.input).toEqual({ id: token.id, kind: token.kind });
});
