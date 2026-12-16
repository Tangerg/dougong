import assert from "node:assert/strict";

// Browsers below the supported baseline lack these keys; native keys can be nonconfigurable,
// so replace the constructor before any package loads.
const maskedSymbol = Symbol.bind(undefined);
const descriptors = Object.getOwnPropertyDescriptors(Symbol);
delete descriptors.dispose;
delete descriptors.asyncDispose;
Object.defineProperties(maskedSymbol, descriptors);
globalThis.Symbol = maskedSymbol;

const { bridge, signal, disposeSymbol, asyncDisposeSymbol } = await import("@dougongjs/reactive");
const [value, setValue] = signal(0);
let updates = 0;
const listener = value.subscribe(() => updates++);
setValue(1);
listener[disposeSymbol]();
setValue(2);
assert.equal(updates, 1);

const core = await import("dougong");
const { createHost, definePlugin } = core;
assert.equal(core.disposeSymbol, disposeSymbol);
assert.equal(core.asyncDisposeSymbol, asyncDisposeSymbol);
const { onAbort } = await import("dougong/advanced");
const controller = new AbortController();
let called = 0;
const detach = onAbort(controller.signal, () => called++);
detach();
controller.abort();
assert.equal(called, 0);
const { createPlatform, memoryLoader } = await import("@dougongjs/platform");
assert.equal(disposeSymbol, Symbol.for("Symbol.dispose"));
assert.equal(asyncDisposeSymbol, Symbol.for("Symbol.asyncDispose"));

const released = [];
let child;
let readable;
const host = createHost();
const initial = host.change();
initial.install("owner", {
  plugin: definePlugin({
    name: "owner",
    setup({ lifetime }) {
      lifetime.use({
        [disposeSymbol]() {
          released.push("root");
        },
      });
      child = lifetime.child("child");
      child.defer(() => released.push("child"));
      readable = bridge(child, signal(7)[0]);
    },
  }),
});
await host.apply(await host.plan(initial));
const subscription = host.diagnostics.subscribe(() => {});
const platform = createPlatform({
  id: "fallback",
  host,
  apiVersion: "1.0.0",
  load: memoryLoader([]),
});
assert.equal("undefined" in host, false);
assert.equal("undefined" in platform, false);
await host.start();
assert.equal(readable.get(), 7);
await child[asyncDisposeSymbol]();
assert.throws(() => readable.get(), /disposed/);
subscription[disposeSymbol]();
await platform[asyncDisposeSymbol]();
assert.equal(platform.diagnostics.get().status, "disposed");
await host[asyncDisposeSymbol]();
assert.equal(host.status, "stopped");
assert.deepEqual(released, ["child", "root"]);
assert.equal("dispose" in Symbol, false);
assert.equal("asyncDispose" in Symbol, false);
console.log(
  "Packed consumer OK: registered disposal symbols across all packages without native keys",
);
