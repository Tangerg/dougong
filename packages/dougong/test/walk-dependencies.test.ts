import { expect, it } from "vitest";
import { walkDependencies } from "../src/advanced";

it("closes open dependency iterators when a visitor rejects a cycle", () => {
  const closed: string[] = [];
  const rejected = new Error("invalid graph");
  function dependencies(node: string) {
    return Object.assign([node === "root" ? "leaf" : "root"].values(), {
      return() {
        closed.push(node);
        if (node === "leaf") throw new Error("iterator close failed");
        return { done: true, value: undefined };
      },
    });
  }
  expect(() =>
    walkDependencies(["root"], dependencies, {
      cycle(path) {
        expect(path).toEqual(["root", "leaf", "root"]);
        throw rejected;
      },
    }),
  ).toThrow(rejected);
  expect(closed).toEqual(["leaf", "root"]);
});
