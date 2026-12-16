import assert from "node:assert/strict";

// A declaration-only consumer must not initialize the execution or disposal runtime.
delete Promise.withResolvers;
delete globalThis.AbortController;
delete globalThis.AbortSignal;
delete globalThis.DOMException;

const { GREETING, ACTIONS, CHANGED, OPTIONAL_REMOTE, REMOTE } = await import("./contracts.mts");
assert.equal(GREETING.kind, "service");
assert.equal(ACTIONS.kind, "extensionPoint");
assert.equal(CHANGED.kind, "event");
assert.deepEqual(OPTIONAL_REMOTE, { kind: "optional", id: REMOTE.id });
console.log("Packed consumer OK: standalone ES2022 contracts");
