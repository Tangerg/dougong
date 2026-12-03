import { expect, it } from "vitest";
import { ReadonlyMapSnapshot } from "../src/advanced";

it("keeps the snapshot read-only even inside a forEach visitor", () => {
  const entries = new Map([["first", 1]]);
  const snapshot = new ReadonlyMapSnapshot(entries);
  entries.set("second", 2);

  const visited: string[] = [];
  snapshot.forEach((value, key, map) => {
    expect(map).toBe(snapshot);
    expect("set" in map).toBe(false);
    expect(value).toBe(1);
    visited.push(key);
  });
  expect(visited).toEqual(["first"]);
});
