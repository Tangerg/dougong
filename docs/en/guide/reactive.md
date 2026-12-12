# Reactive state and observation

`@dougongjs/reactive` has no external dependencies and does not depend on Host. `signal` creates a writable `Signal`, `computed` produces a lazy `ReadonlySignal`, and `batch` coalesces notifications. Read with `get()`; `subscribe(listener)` notifies without immediate replay. A `Signal` notifies when its value changes. A computed signal notifies when it is invalidated, before it evaluates, so its value may be unchanged; a listener that needs to know reads and compares it. Subscriptions implement standard `Disposable`.

For explicit disposal, import `disposeSymbol` or `asyncDisposeSymbol` from `@dougongjs/reactive`. These keys also work on supported runtimes without native disposal symbols.

Callbacks passed to `batch`, `computed`, `subscribe` and `observe` must finish synchronously. Their public types reject direct Promise or PromiseLike results, including unions with an asynchronous branch; an explicit `void` type argument cannot discard an asynchronous result. Runtime validation still checks inputs already erased to `unknown`, `any` or a void-returning function type. A rejected async callback may already have produced effects, and the batch cannot revoke its continuation. Promises may remain data, as in `signal(promise)` or `computed(() => ({ pending: promise }))`. Use Lifetime `spawn` to own asynchronous work and join its shutdown.

```ts
import { bridge, computed, observe, signal } from "@dougongjs/reactive";

const query = signal("");
const readableFromAnotherBundle = obtainReadable();
const local = bridge(lifetime, readableFromAnotherBundle);
const title = computed(() => `${query.get()}: ${local.get()}`);

observe(lifetime, title, (value, generation) => {
  generation.spawn((signal) => render(value, signal));
});
```

A write marks dependent computed signals stale without evaluating them. Subscribers continue receiving invalidations even when they defer reading the value. A batch delays notification, but eligibility is decided at each write: subscribing to a computed signal after a write, even inside the same batch or from another listener, does not replay that write. A later write in the batch can notify the new subscriber. A shared dependency is checked at most once between writes, so repeated reads of a diamond graph do not rewalk each path. Reading a cyclic computation throws. When an input breaks the cycle, direct reads and subscribers that caught the error can recover.

A computed collector tracks nodes from its own module copy. For another bundle, another copy of the package or another implementation, use the `Readable<T>` protocol and explicitly enter the local graph with `bridge(owner, source)`. `BridgeOwner` only needs `defer`. The caller's Lifetime owns the subscription; no cross-copy global collector exists.

Bridge rereads after subscribing to close the attachment window. On owner shutdown it unsubscribes, invalidates local dependants and clears the retained value. Existing subscribers receive one terminal invalidation, including inside a batch, unless they unsubscribe before delivery. Terminal get and subscribe calls reject; do not retain a bridge beyond its owner's lifetime.

If a foreign getter notifies again before returning, bridge retains the newest read and coalesces local notification until the outermost read ends. Subscriber failures propagate through the same batch error channel instead of being discarded as obsolete getter failures. An enclosing batch still defers delivery until that batch ends.

Once attached, a failed source read invalidates the bridge: local reads throw the source error, and a later successful read recovers even if the value equals its last success.

`observe(owner, source, observer)` creates a child owner for each source value. Replacement fully disposes the previous child before creating another; changes arriving during a transition coalesce to the latest value. The returned `AsyncDisposable` joins one registration release across concurrent and repeated calls, including a failed release. Cancelling the drain task also closes the observation, withdrawing its source subscription and joining the current child's release. If the initial observer closes its owner synchronously, construction fails before the background task starts.

Closing during replacement still releases the child obtained by that replacement. The observer callback starts only while the observation is open.

If the scheduler settles the task before dispatching it, the observation withdraws its subscription and releases the current child through the same registration. Await the observation handle’s disposal to join that cleanup and receive any release failure.

The scheduler must return a task with a completion receipt. A missing receipt or a plain value makes construction fail and releases the acquired runner, subscription and child. Native Promises use their internal settlement across realms. For a structural thenable, the observer captures its `then` method once.

Public types: `Readable`, `Signal`, `ReadonlySignal`, `BridgeOwner`, `ObservationOwner`, `ObservationTask`, `Observer`. `ObservationOwner` needs `defer`, `child` and `spawn`; the returned child supplies standard async disposal. The parent need not expose a disposer. Compatible owners need not inherit framework classes.

Observation only needs the drain task's completion. `ObservationTask` has no type parameter and exposes `result: PromiseLike<unknown>`; `spawn` accepts a task returning `void | PromiseLike<void>`. An owner with a generic `spawn` or a Task carrying result data still satisfies this narrower protocol. Observation does not interpret that payload. Existing declarations using `ObservationTask<T>` must remove the type argument.

Observers register resources synchronously. Use `generation.spawn` for asynchronous work. The observation task's owner reports failures; a failed old-generation exit never silently starts a replacement.

`observe` normally infers the value, child owner and callback result, accepting both callbacks without a return and callbacks such as `value => values.push(value)`. Explicit `Observer<T, Child>` declarations and calls supplying only `observe<T, Child>` default to a synchronous `void` result. Supply a third `Result` type or let the call infer it when retaining another synchronous return type. Do not annotate an asynchronous callback as `void` to bypass static checking.

Each connection captures the source and owner methods on entry and calls them on their original objects for its lifetime. The source value can update normally. To replace the reader, subscription or child factory, close the observation or the bridge’s owning Lifetime and connect again. When taking ownership of a `Disposable` or `AsyncDisposable`, the adapter binds the release method to its original object. When unsubscribing, it drops the stored cleanup callback before invoking it once. When an observation starts releasing a child, the resulting promise replaces the bound release method. Any failure remains in the owner's release outcome and is returned by later close requests.

Closing the observation handle waits for both local cleanup and removal of the owner registration. Even if the owner rejects before invoking its callback, the observation unsubscribes, closes the drain task and releases the current child. Independent failures produce an `AggregateError` with the local error first. If the owner forwards the same failure, the caller receives it once.

After an observation finishes closing, retaining its handle or the cleanup callback registered with its owner no longer keeps the source, observer or owner alive through the observation. Failed construction also releases the local observation binding.

## Asynchronous result protocol

A synchronous callback (batch, calculation, subscriber or observer) returning a Promise or another thenable is rejected with TypeError, and the rejected asynchronous result is still observed. Asynchronous release follows standard Promise semantics: child, drain-task and owner-registration disposal all join their actual outcome before replacement or observation completion.
