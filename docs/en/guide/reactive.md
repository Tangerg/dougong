# Reactive state and observation

`@dougongjs/reactive` has no external dependencies and does not depend on a Host. `signal` creates a writable `Signal`, `computed` creates a lazy `ReadonlySignal`, and `batch` merges notifications. `get()` reads, and `subscribe(listener)` does not replay and returns a standard Disposable. For explicit disposal, import `disposeSymbol` or `asyncDisposeSymbol` from this package; they work in runtimes without native disposal symbols.

```ts
import { bridge, computed, observe, signal } from "@dougongjs/reactive";

const query = signal("");
const local = bridge(lifetime, readableFromAnotherBundle);
const title = computed(() => `${query.get()}: ${local.get()}`);

observe(lifetime, title, (value, generation) => {
  generation.spawn((signal) => render(value, signal));
});
```

Callbacks passed to `batch`, `computed`, `subscribe` and `observe` must complete synchronously. The types reject callbacks that return a Promise or thenable, and the runtime rejects them with a TypeError while observing the asynchronous result. Promises may be stored as data; asynchronous work is managed through the owner's `spawn`.

## Signals

A `Signal` notifies only when its value changes. A write immediately invalidates dependent computeds without computing them; a computed notifies on invalidation, when its value may not have changed, so subscribers read and compare when they need to. Which subscriptions are notified is decided at write time and `batch` only defers delivery, so a computed subscribed after a write does not receive that write's notification. A diamond dependency is validated once between writes. A computation cycle throws on read and recovers once its inputs break the cycle.

## Bridges

`Readable<T>` is the structural `get()` plus `subscribe()` protocol. A source from another bundle, version copy or implementation joins the local dependency graph through `bridge(owner, source)`; its subscription is owned through the `BridgeOwner`'s `defer`, and no state is shared globally across copies. When the owner exits, the bridge cancels the external subscription, clears the stored value and gives existing subscriptions one terminal notification; `get` and `subscribe` throw afterward. A failing source read makes the local read throw the same error until the next successful read.

## Observation

`observe(owner, source, observer)` creates one child owner per source value: it releases the previous subtree completely before creating the next, and multiple changes during a switch merge into the latest value. An `ObservationOwner` only provides `defer`, `child` and `spawn`, and its children implement standard asynchronous disposal. `ObservationTask` describes completion only; its `result` is a `PromiseLike<unknown>`.

An `Observer` registers resources synchronously and hands asynchronous work to `generation.spawn`. Failures it throws are reported by the observation task's owner, and a failed release of the previous generation does not start a new one. An explicitly written `Observer<T, Child>` defaults to a `void` result; give a third type argument for another synchronous result.

The returned `AsyncDisposable` ends observation early: it cancels the subscription, ends the draining task, releases the current child and waits for owner unregistration. Repeated closes share one result. If local release and unregistration fail independently, the result is an `AggregateError` with the local error first. A scheduler that ends the task early closes the observation through the same path.

Observations and bridges capture the source's and owner's methods when they connect; to switch implementations, close the connection and connect again.
