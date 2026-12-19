# Reactive state and observation

`@dougongjs/reactive` has no external dependencies and does not depend on a Host. `signal` returns a frozen pair containing a read-only `Signal` and its writer. Keep the writer with the state owner and share the signal directly. `computed` creates a lazy `Signal`, and `batch` groups writes. `get()` reads, and `subscribe(listener)` does not replay and returns a standard Disposable. Call `subscription[Symbol.dispose]()` to unsubscribe or `await observation[Symbol.asyncDispose]()` to close an observation.

```ts
import { bridge, computed, observe, signal } from "@dougongjs/reactive";

const [query, setQuery] = signal("");
const local = bridge(lifetime, readableFromAnotherBundle);
const title = computed(() => `${query.get()}: ${local.get()}`);

observe(lifetime, title, (value, generation) => {
  generation.spawn((signal) => render(value, signal));
});
setQuery("dougong");
```

Callbacks passed to `batch`, `computed`, `subscribe` and `observe` must complete synchronously. The types reject callbacks that return a Promise or thenable, and the runtime rejects them with a TypeError while observing the asynchronous result. Promises may be stored as data; asynchronous work is managed through the owner's `spawn`.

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

A `computed` calculation can run repeatedly or never run. Keep it pure. Writing signals, subscribing, creating, refreshing or disposing a bridge, and starting an observation during calculation throw a `TypeError`. Subscribe outside the calculation and give the subscription to its owner, or use `observe` to manage resources for each value.

An unobserved `computed` stays lazy. Each round commits all source writes and settles the observed graph before delivering callbacks. Source notifications precede derived notifications. Each computed node propagates a change to its direct dependents and subscribers only if its value or thrown error changes by `Object.is`. Failure and recovery each count as a change. A circular computation throws on read and can recover when an input breaks the cycle. Use events to record individual actions.

## Bridges

If a foreign `Readable` notifies during `get()`, both `bridge` and `observe` discard that superseded value or error and read again once the getter returns. The source must eventually allow a read without notifying. Only a settled result can cause `observe` to replace live resources.

A bridge subscribes before reading its initial value. Updates follow local signal commit rules. Owner shutdown revokes reads immediately and discards any pending value, even inside a batch.

`Readable<T>` is the structural `get()` plus `subscribe()` protocol. A source from another bundle, version copy or implementation joins the local dependency graph through `bridge(owner, source)`; its subscription is owned through the `BridgeOwner`'s `defer`, and no state is shared globally across copies. When the owner exits, the bridge cancels the external subscription, clears the stored value and gives existing subscriptions one terminal notification; `get` and `subscribe` throw afterward. A failing source read makes the local read throw the same error until the next successful read.

## Observation

`observe(owner, source, observer)` creates one child owner per source value: it releases the previous subtree completely before creating the next, and multiple changes during a switch merge into the latest value. An `ObservationOwner` only provides `defer`, `child` and `spawn`, and its children implement standard asynchronous disposal. `ObservationTask` describes completion only; its `result` is a `PromiseLike<unknown>`. The task receives a structural `CancellationSignal`. A custom owner can implement the protocol without a DOM or a Core dependency.

An `Observer` registers resources synchronously and hands asynchronous work to `generation.spawn`. Failures it throws are reported by the observation task's owner, and a failed release of the previous generation does not start a new one. An explicitly written `Observer<T, Child>` defaults to a `void` result; give a third type argument for another synchronous result.

The returned `AsyncDisposable` ends observation early: it cancels the subscription, ends the draining task, releases the current child and waits for owner unregistration. Repeated closes share one result. If local release and unregistration fail independently, the result is an `AggregateError` with the local error first. A scheduler that ends the task early closes the observation through the same path.

Observations and bridges capture the source's and owner's methods when they connect. To switch implementations, close the connection and connect again. A custom signal's `onAbort` must return a synchronous `Disposable`. The task captures its release method at registration and reports a release failure alongside any read or cleanup failure.

Registration methods must return their handles immediately, even when disposal is asynchronous. If a method returns a Promise in place of a handle, the registration fails immediately. A handle that arrives later is released once. A failure of that late release reaches the runtime as a separate rejection.

`bridge` and `observe` connect synchronously. If connection fails and rollback succeeds, the caller gets the original error. If local cleanup or owner unregistration also throws synchronously, the caller gets an `AggregateError` listing the connection, cleanup and unregistration failures in that order. Custom owners must await the cleanup registered through `defer` and report later asynchronous failures. Closing an observation counts a cleanup failure forwarded by the owner once. If the owner fails without calling the cleanup, both failures count even when they share the same error object.
