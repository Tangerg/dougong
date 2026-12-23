# @dougongjs/reactive

Independent synchronous signals, computed values and batched updates. No external runtime dependencies.

Read the [upgrade guide](https://tangerg.github.io/dougong/en/guide/upgrading) for migration steps and release notes for your target version.

```ts
import { batch, computed, signal } from "@dougongjs/reactive";

const [first, setFirst] = signal("Dougong");
const [last, setLast] = signal("Plugins");
const title = computed(() => `${first.get()} ${last.get()}`);
const subscription = title.subscribe(() => render(title.get()));
batch(() => {
  setFirst("Typed");
  setLast("Composition");
});
subscription[Symbol.dispose]();
```

Share the read-only signal and keep its writer with the state owner. Reads inside `batch` and subscriber callbacks see committed values. Writes commit together at the end of the outer batch or delivery round. A throwing batch callback still commits its writes.

`Readable<T>` exposes `get()` and `subscribe()`; subscriptions implement standard `Symbol.dispose` and do not replay. `bridge(readable)` adapts another module copy or implementation into the local dependency graph and returns a signal that you dispose, for example with `lifetime.use(bridge(readable))`.

Keep `computed` pure. Create subscriptions and bridges outside calculations so their owner can dispose them. To rebuild resources for each value, pass a signal to [`observe`](https://tangerg.github.io/dougong/en/guide/lifetime#observe) from `dougong`.

Callbacks passed to `batch`, `computed` and `subscribe` must complete synchronously; types and runtime checks both reject asynchronous results.

[Guide](https://tangerg.github.io/dougong/en/guide/reactive) · [ESM runtime requirements](https://tangerg.github.io/dougong/en/guide/getting-started#runtime-requirements)
