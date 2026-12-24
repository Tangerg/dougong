# Lifetime and resources

Every execution of a plugin has a Lifetime. The plugin hands over what it opens and the work it has in progress, and the Lifetime ends both when the plugin stops.

```ts
const feed = definePlugin({
  name: "feed",
  async setup({ lifetime, logger }) {
    const socket = await connect("wss://example.com", lifetime.signal);
    lifetime.defer(() => socket.close());
    lifetime.spawn(async (signal) => {
      for await (const message of socket.messages(signal)) logger.info(message);
    });
  },
});
```

| Member | Purpose |
| --- | --- |
| `signal` | Aborts when the plugin stops. Pass it to `fetch` and other operations that can be cancelled |
| `defer(cleanup)` | Registers a cleanup function, which can be asynchronous |
| `track(work)` | Runs `work(signal)` and returns its result. The stop waits for it. A failure belongs to the caller |
| `spawn(task)` | Runs `task(signal)` in the background and returns the function that stops it. A failure goes to the `onError` of the Host |
| `child(label)` | Creates a child Lifetime, which can end earlier with `dispose()` |

The function that `spawn` returns, a `ChildLifetime`, the function that removes a listener and a `Contribution` can be called again at any time, so they still refer to what they have ended. Do not keep them longer than you need them.

## How a Lifetime ends

1. It aborts `signal` and ends all child Lifetimes.
2. It waits for the work in `setup`, `track` and `spawn`, and for listeners and borrowers that are still running.
3. It runs the cleanup functions in reverse order, each after the one before has finished.

JavaScript cannot terminate running code, so work has to observe `signal`. Work that ignores it keeps the stop waiting, see [stopping](./transactions.md#stop).

Work and cleanup functions must not wait for the end of their own Lifetime, because each would wait for the other. A listener that closes the child Lifetime it was registered with, for example, calls `lifetime.spawn(() => child.dispose())` and does not await `child.dispose()` itself.

Once a Lifetime has begun to end, it accepts no new child Lifetimes or work, and trying throws `LIFETIME_DISPOSED`. `defer` stays available until the last cleanup function has finished, so work that is still ending can hand over a resource it has just acquired.

## When a cleanup fails

A failing cleanup function does not keep the others from running. If a child Lifetime could not release everything, its parent keeps its own resources, because they may still be in use. A failed cleanup is not tried again, and the command that stops the plugin ends in [quarantine](./transactions.md#quarantine).

## Following a value {#observe}

```ts
import { observe } from "dougong";

observe(lifetime, endpoint, (url, current) => {
  const connection = connect(url);
  current.defer(() => connection.close());
});
```

`observe` creates a child Lifetime for each value of its source. When the value changes, the child of the old value ends first. Then the callback runs with the latest value. Values that came and went in between are skipped.

The source can be any [`Readable`](./reactive.md#readable): a signal, the view of an extension point or `host.diagnostics`. The returned function ends the observation. It also ends if the source or the callback throws. An error in the first call is thrown to the caller, and later errors go to `onError`.

## Cancellation {#cancellation}

Everything that can be cancelled takes a standard `AbortSignal`. Two functions cover common cases:

- `waitForResult(signal, start)` runs `start(signal)` and waits for its result. An abort only ends the waiting. The work itself stops only if it observes `signal`.
- `isCancellationReason(signal, error)` tells whether an error comes from this abort, to distinguish a cancellation from a real failure.
