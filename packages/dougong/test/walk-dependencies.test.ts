import { expect, it } from "vitest";
import { walkDependencies } from "../src/advanced";

it("closes open dependency iterators when a visitor rejects a cycle", () => {
  const closed: string[] = [];
  const rejected = new Error("invalid graph");
  function* roots() {
    try {
      yield "root";
    } finally {
      closed.push("roots");
    }
  }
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
    walkDependencies(roots(), dependencies, {
      cycle(path) {
        expect(path).toEqual(["root", "leaf", "root"]);
        throw rejected;
      },
    }),
  ).toThrow(rejected);
  expect(closed).toEqual(["leaf", "root", "roots"]);
});

it.each(["enter", "leave", "cycle"] as const)("rejects an asynchronous %s visitor", (event) => {
  const asynchronous = () => Promise.resolve();
  expect(() => walkDependencies([0], () => [0], { [event]: asynchronous })).toThrow(
    "Dependency visitors must be synchronous",
  );
});
