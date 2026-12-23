# @dougongjs/reactive

Observable values without dependencies.

```ts
import { batch, computed, signal } from "@dougongjs/reactive";

const [first, setFirst] = signal("Ada");
const [last, setLast] = signal("Byron");
const name = computed(() => `${first.get()} ${last.get()}`);

const stop = name.subscribe(() => console.log(name.get()));
batch(() => {
  setFirst("Augusta");
  setLast("King");
}); // Augusta King
stop();
```

React reads a value with `useSyncExternalStore(name.subscribe, name.get)`.

[Guide](https://tangerg.github.io/dougong/en/guide/reactive) · [Upgrading](https://tangerg.github.io/dougong/en/guide/upgrading)
