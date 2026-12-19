# @dougongjs/reactive

Independent synchronous signals and structurally owned reactive generations. No external runtime dependencies.

Read the [upgrade guide](https://tangerg.github.io/dougong/en/guide/upgrading) for migration steps and release notes for your target version.

```ts
import { batch, computed, disposeSymbol, signal } from "@dougongjs/reactive";

const [first, setFirst] = signal("Dougong");
const [last, setLast] = signal("Plugins");
const title = computed(() => `${first.get()} ${last.get()}`);
const subscription = title.subscribe(() => render(title.get()));
batch(() => {
  setFirst("Typed");
  setLast("Composition");
});
subscription[disposeSymbol]();
```

Share the read-only signal and keep its writer with the state owner. Reads inside `batch` and subscriber callbacks see committed values. Writes commit together at the end of the outer batch or delivery round. A throwing batch callback still commits its writes.

`Readable<T>` exposes `get()` and `subscribe()`; subscriptions implement standard `Symbol.dispose` and do not replay. `bridge(owner, readable)` adapts another module copy or implementation into the local dependency graph. `observe(owner, readable, observer)` releases the previous child before building the next one; the owner supplies `child`, `defer` and `spawn`, and no framework base class is required.

Keep `computed` pure. Establish subscriptions, bridges and observations outside calculations so the owner can dispose them.

Callbacks passed to `batch`, `computed`, `subscribe` and `observe` must complete synchronously; types and runtime checks both reject asynchronous results. Use `generation.spawn` for asynchronous observer work.

[Guide](https://tangerg.github.io/dougong/en/guide/reactive) · [ESM runtime requirements](https://tangerg.github.io/dougong/en/guide/getting-started#runtime-requirements)
