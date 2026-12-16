# Reactive state and observation

`@dougongjs/reactive` has no external dependencies and does not depend on a Host. `signal` returns a frozen pair containing a read-only `Signal` and its writer. Keep the writer with the state owner and share the signal directly. `computed` creates a lazy `Signal`, and `batch` merges notifications. `get()` reads, and `subscribe(listener)` does not replay and returns a standard Disposable. For explicit disposal, import `disposeSymbol` or `asyncDisposeSymbol` from this package; they work in runtimes without native disposal symbols.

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

A write is visible immediately, including inside `batch`. A writable signal invalidates subscribers on a change. An unobserved `computed` stays lazy. A subscribed one checks its result before delivery and notifies only when its value or thrown error changes by `Object.is`. Failure and recovery each count as a change. A circular computation throws on read and can recover when an input breaks the cycle.

Each subscription starts from the result at the time it joins. If a batch changes a computed value from 0 to 1 and back to 0, existing subscribers see no change. A subscriber that joined at 1 receives the final 0. Subscribe to the input directly if its changes matter even when the derived result stays equal.

## Bridges

`Readable<T>` is the structural `get()` plus `subscribe()` protocol. A source from another bundle, version copy or implementation joins the local dependency graph through `bridge(owner, source)`; its subscription is owned through the `BridgeOwner`'s `defer`, and no state is shared globally across copies. When the owner exits, the bridge cancels the external subscription, clears the stored value and gives existing subscriptions one terminal notification; `get` and `subscribe` throw afterward. A failing source read makes the local read throw the same error until the next successful read.

## Observation

`observe(owner, source, observer)` creates one child owner per source value: it releases the previous subtree completely before creating the next, and multiple changes during a switch merge into the latest value. An `ObservationOwner` only provides `defer`, `child` and `spawn`, and its children implement standard asynchronous disposal. `ObservationTask` describes completion only; its `result` is a `PromiseLike<unknown>`.

An `Observer` registers resources synchronously and hands asynchronous work to `generation.spawn`. Failures it throws are reported by the observation task's owner, and a failed release of the previous generation does not start a new one. An explicitly written `Observer<T, Child>` defaults to a `void` result; give a third type argument for another synchronous result.

The returned `AsyncDisposable` ends observation early: it cancels the subscription, ends the draining task, releases the current child and waits for owner unregistration. Repeated closes share one result. If local release and unregistration fail independently, the result is an `AggregateError` with the local error first. A scheduler that ends the task early closes the observation through the same path.

Observations and bridges capture the source's and owner's methods when they connect; to switch implementations, close the connection and connect again.
