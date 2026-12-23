# Reactive state

`@dougongjs/reactive` provides signals, computed values and batched updates. It has no external dependencies and does not depend on a Host. `signal` returns a frozen pair containing a read-only `Signal` and its writer. Keep the writer with the state owner and share the signal directly. `computed` creates a lazy `Signal`, and `batch` groups writes. `get()` reads, and `subscribe(listener)` does not replay and returns a standard Disposable.

```ts
import { batch, computed, signal } from "@dougongjs/reactive";

const [origin, setOrigin] = signal("https://api.example");
const [account, setAccount] = signal("alice");
const endpoint = computed(() => `${origin.get()}/events/${account.get()}`);
const subscription = endpoint.subscribe(() => console.log(endpoint.get()));
batch(() => {
  setOrigin("https://edge.example");
  setAccount("bob");
}); // https://edge.example/events/bob
subscription[Symbol.dispose]();
```

Give a signal to [`observe`](./lifetime.md#observe) in Core when connections, tasks or other resources must be rebuilt for each value.

Callbacks passed to `batch`, `computed` and `subscribe` must complete synchronously. The types reject callbacks that return a Promise or thenable, and the runtime rejects them with a TypeError while observing the asynchronous result. Promises may be stored as data.

## Signals

Outside batches and subscriber callbacks, a writer commits its value and delivers notifications synchronously. Inside `batch`, `get()` reads the last commit. Nested batches share one commit. When the outer callback exits, each source commits only its final write, in order of first write. An `Object.is` round trip skips even dependency invalidation. Subscriptions that join before commit receive the change.

```ts
const [count, setCount] = signal(0);
batch(() => {
  setCount(1);
  setCount(2);
  console.log(count.get()); // 0
});
console.log(count.get()); // 2
```

Subscribers in a round see the same committed signal values. Their writes commit together after the round. If the first subscriber writes 2 on seeing 1, both subscribers see 1 and then 2. Feedback writes must converge. A throwing batch callback still commits its writes. Delivery continues past subscriber failures, then throws the failure or an ordered `AggregateError` synchronously.

A `computed` calculation can run repeatedly or never run. Keep it pure. Writing signals, subscribing, and creating, refreshing or disposing a bridge during calculation throw a `TypeError`. Subscribe outside the calculation and give the subscription to its owner, or use [`observe`](./lifetime.md#observe) to manage resources for each value.

An unobserved `computed` stays lazy. Each round commits all source writes and settles the observed graph before delivering callbacks. Source notifications precede derived notifications. Each computed node propagates a change to its direct dependents and subscribers only if its value or thrown error changes by `Object.is`. Failure and recovery each count as a change. A circular computation throws on read and can recover when an input breaks the cycle. Use events to record individual actions.

## Bridges

`Readable<T>` is the structural `get()` plus `subscribe()` protocol. `bridge(source)` joins a source from another bundle, version copy or implementation to the local dependency graph, with no state shared globally across copies. It returns a `Signal` with a standard disposal method, and the caller releases it:

```ts
import { bridge, computed } from "@dougongjs/reactive";

const remote = context.lifetime.use(bridge(readableFromAnotherBundle));
const title = computed(() => `${query.get()}: ${remote.get()}`);
```

A bridge subscribes before reading its initial value. Updates follow local signal commit rules. A failing source read makes the local read throw the same error until the next successful read. If the source notifies during `get()`, the bridge discards that superseded value or error and reads again once the getter returns. The source must eventually allow a read without notifying.

Disposal immediately revokes reads, cancels the external subscription and discards any pending value, even inside a batch. Existing subscriptions receive one terminal notification. `get` and `subscribe` throw afterward.

A bridge captures the source's methods when it connects. To switch implementations, dispose the bridge and create another. The source's `subscribe` must return a synchronous `Disposable` immediately. If the first read fails, the caller gets the original error. If cancelling the external subscription also fails, the caller gets an `AggregateError` listing both in that order.
