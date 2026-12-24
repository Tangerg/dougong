# Reactive state

`@dougongjs/reactive` provides observable values. It has no dependencies and works on its own.

```ts
import { batch, computed, signal } from "@dougongjs/reactive";

const [origin, setOrigin] = signal("https://api.example");
const [account, setAccount] = signal("alice");
const endpoint = computed(() => `${origin.get()}/events/${account.get()}`);

const stop = endpoint.subscribe(() => console.log(endpoint.get()));
batch(() => {
  setOrigin("https://edge.example");
  setAccount("bob");
}); // https://edge.example/events/bob
stop();
```

- `signal(initial)` returns a value, its setter and a function that reads [the latest write](#writing). The owner keeps the two functions and shares only the value.
- `computed(calculate, equals?)` derives a value from others. With subscribers it is calculated after a source has changed. Without them this waits until somebody reads it, and until then it keeps its last result and what it was calculated from. A result that equals the previous one is not announced. The comparison is `Object.is` unless you pass another.
- `batch(operation)` combines notifications. Writes take effect at once, and listeners run once when the outermost `batch` has ended.

A calculation must only calculate. Writing a signal in it throws a `TypeError`, and so does a value that depends on itself. Any other error it throws reaches whoever reads the value.

## Readable {#readable}

Everything that can be observed is a `Readable`:

| Member | Purpose |
| --- | --- |
| `get()` | Returns the current value, and the same one until something changes |
| `subscribe(listener)` | Calls `listener` after every change, never for the current value. Returns the function that ends the subscription |

`host.diagnostics`, `platform.diagnostics` and the views of extension points are also `Readable`. You can use them in `computed`, pass them to [`observe`](./lifetime.md#observe), or read them in React with `useSyncExternalStore(value.subscribe, value.get)`.

An error that a listener throws becomes an unhandled Promise rejection. It does not affect the writer or other listeners.

## Writing in a listener {#writing}

All listeners of a change see the same values, in whatever order they have subscribed. What a listener writes takes effect after the others have run as well, and then begins another round of notifications. Until then `get()` returns the previous value, also to the listener that has written.

If a signal is written several times in the meantime, the last write counts. An owner that builds on what it has written reads it with the third function:

```ts
const [log, setLog, latestLog] = signal<readonly string[]>([]);
const append = (line: string) => setLog([...latestLog(), line]);
```

In the calculation of a `computed` value it is the same as `get()`, because everyone sees the result.

A value only tells how things are now. Use an [Event](./writing-plugins.md#events) for whatever has to be handled each time it happens.

## Bridging {#bridge}

`computed` only follows values that come from the same copy of `@dougongjs/reactive`. Connect any other source with `bridge`, such as a browser state or a value from another bundle:

```ts
import { bridge, computed } from "@dougongjs/reactive";

const [online, close] = bridge({
  get: () => navigator.onLine,
  subscribe(listener) {
    const controller = new AbortController();
    addEventListener("online", listener, { signal: controller.signal });
    addEventListener("offline", listener, { signal: controller.signal });
    return () => controller.abort();
  },
});
const status = computed(() => (online.get() ? "online" : "offline"));
```

The source is read whenever it announces a change. After `close` it is not read again, and the value stays what it was. In a plugin, write `lifetime.defer(close)`.
