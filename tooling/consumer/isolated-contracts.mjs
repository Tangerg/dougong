import assert from "node:assert/strict";

// The native disposal keys can be nonconfigurable. Each process starts before any package loads.
const missing = process.argv[2];
const masked = Symbol.bind(undefined);
const descriptors = Object.getOwnPropertyDescriptors(Symbol);
if (missing === "es2022") {
  delete Promise.withResolvers;
  delete descriptors.dispose;
  delete descriptors.asyncDispose;
} else {
  delete descriptors[missing];
}
Object.defineProperties(masked, descriptors);
globalThis.Symbol = masked;
delete globalThis.AbortController;
delete globalThis.AbortSignal;
delete globalThis.DOMException;

const { GREETING, ACTIONS, CHANGED, OPTIONAL_REMOTE, REMOTE } = await import("./contracts.mts");
assert.equal(GREETING.kind, "service");
assert.equal(ACTIONS.kind, "extensionPoint");
assert.equal(CHANGED.kind, "event");
assert.deepEqual(OPTIONAL_REMOTE, { kind: "optional", id: REMOTE.id });

const requirement =
  missing === "es2022" ? /Promise\.withResolvers/ : /Symbol\.dispose and Symbol\.asyncDispose/;
for (const entry of ["dougong", "dougong/advanced", "@dougongjs/platform", "@dougongjs/reactive"])
  await assert.rejects(import(entry), requirement);
assert.equal(Symbol, masked);
assert.equal(Symbol.dispose, descriptors.dispose?.value);
assert.equal(Symbol.asyncDispose, descriptors.asyncDispose?.value);
console.log(`Packed consumer OK: only contracts load (${missing})`);
