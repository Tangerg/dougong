import assert from "node:assert/strict";

// The native disposal keys can be nonconfigurable. Each process starts before any package loads.
const missing = process.argv[2];
const masked = Symbol.bind(undefined);
const descriptors = Object.getOwnPropertyDescriptors(Symbol);
let requirement;
if (missing === "es2022") {
  delete Promise.withResolvers;
  delete descriptors.dispose;
  delete descriptors.asyncDispose;
  requirement = /Promise\.withResolvers/;
} else if (missing === "isError") {
  delete Error.isError;
  requirement = /Error\.isError/;
} else {
  delete descriptors[missing];
  requirement = /Symbol\.dispose and Symbol\.asyncDispose/;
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

for (const entry of ["dougong", "dougong/advanced", "@dougongjs/platform", "./dist/advanced.mjs"])
  await assert.rejects(import(entry), requirement);
if (missing === "isError") {
  const { signal } = await import("@dougongjs/reactive");
  const [source] = signal(42);
  assert.equal(source.get(), 42);
} else await assert.rejects(import("@dougongjs/reactive"), requirement);
assert.equal(Symbol, masked);
assert.equal(Symbol.dispose, descriptors.dispose?.value);
assert.equal(Symbol.asyncDispose, descriptors.asyncDispose?.value);
console.log(`Packed consumer OK: native and bundled runtime requirements (${missing})`);
