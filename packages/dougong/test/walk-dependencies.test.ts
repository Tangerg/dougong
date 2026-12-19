import { expect, it, vi } from "vitest";
import { walkDependencies } from "../src/advanced";

it("uses the iterator's original next method and receiver for the entire traversal", () => {
  const edges = ["left", "right"].values();
  const next = edges.next;
  const read = vi.fn<() => typeof next>(() => next);
  Object.defineProperty(edges, "next", { get: read });
  const entered: string[] = [];
  walkDependencies(["root"], (node) => (node === "root" ? edges : []), {
    enter(node) {
      entered.push(node);
    },
  });
  expect(entered).toEqual(["root", "left", "right"]);
  expect(read).toHaveBeenCalledOnce();
});

it("rejects a non-object iterator result before publishing a dependency", () => {
  const edges = ["leaf"].values();
  const next = vi.fn<() => unknown>().mockReturnValueOnce(1).mockReturnValue({ done: true });
  Object.defineProperty(edges, "next", { value: next });
  const enter = vi.fn<(node: string) => void>();
  expect(() =>
    walkDependencies(["root"], (node) => (node === "root" ? edges : []), { enter }),
  ).toThrow(TypeError);
  expect(enter).toHaveBeenCalledExactlyOnceWith("root", undefined);
  expect(next).toHaveBeenCalledOnce();
});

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
