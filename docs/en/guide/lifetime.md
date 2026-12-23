# Lifetime and resources

A Lifetime is a structured resource tree. Each Instance owns a root; a plugin registers work and resources through `context.lifetime` and creates subtrees it can release early with `child(label)`. Only the Engine can stop a whole Instance.

| Capability | Guarantee |
| --- | --- |
| `use(resource)` | Adopts a resource with a standard disposal method and returns it |
| `defer(cleanup)` | Registers a final cleanup and returns a handle that can release it early |
| `child(label)` | Creates a `ChildLifetime` owned by the parent tree; `child[Symbol.asyncDispose]()` closes it early |
| `spawn(task)` | Starts a cancellable background task; `result` settles with the task, and failures also reach the Host reporter |
| `run(task, signal?)` | Runs owned work for a caller; shutdown or `signal` cancels it, and failures reject only the returned Promise |
| `track(start)` | Calls `start(signal)` synchronously and returns its Promise unchanged; shutdown aborts and waits for it |
| `acquire(factory)` | Registers the obligation before creating the resource; the Promise fulfills with the adopted resource |
| `interrupt(callback)` | Registers an interruption that runs before work is drained, such as closing a blocking read |
| `signal` | The cooperative cancellation signal |

```ts
const connection = await lifetime.acquire(async (signal) => openConnection(signal));
lifetime.interrupt(() => connection.interruptRead());
lifetime.spawn((signal) => connection.readUntilClosed(signal));
```

The type argument of `acquire` is the factory's return type, and `Awaited<Result>` must satisfy `Resource`. Usually let TypeScript infer it; for an explicitly annotated async factory write `acquire<Promise<Connection>>`.

## Ownership

An external resource object has one Lifetime owner at a time; no other Lifetime can adopt it until it has been released successfully. Give a shared resource to one explicit Lifetime and pass access through Service parameters.

Handles returned by `defer`, `interrupt`, Tasks, child Lifetimes, observations, event listeners and contributions control only their original registration. `use` and `acquire` refuse to adopt such control handles; call the handle's standard disposal method to end it early.

`Symbol.dispose` must complete synchronously; use `Symbol.asyncDispose` for asynchronous release. A synchronous disposal that returns a Promise or thenable is rejected with a TypeError, and the resource stays with its Lifetime.

## Shutdown order

Shutdown seals ingress, withdraws publications, propagates cancellation, runs every interruption, waits for running work and acquisitions, and finally releases resources in reverse order. Use `interrupt` to unblock work and `defer` for teardown that can happen only after tasks end.

Sealing and cancellation are separate stages. The Engine seals the affected generations first and then waits for consumers in dependency order, so a provider can be `sealed` before its signal aborts: new `acquire` calls are refused, while acquisitions already registered can still deliver resources so consumers can finish a final flush.

Foreground borrows (`host.use`, `host.useSync`, contribution `use` and leases) keep the owner busy. A Host change affecting it rejects with `HOST_BUSY`. Explicit child disposal withdraws contributions and signals cancellation, then waits for borrowers before cleanup. Waiting for that same subtree to close while holding a lease can deadlock.

A lease keeps the original reference across updates. New borrows can see a replacement while the old lease still points to its original value. Closures, mutable objects and external resources can change. The framework revokes reads through its handles on release. Application code must stop using any raw JavaScript references it already extracted.

The Lifetime that created event, contribution and logging methods revokes them. They do not count toward a snapshot's `cleanups`. Cleanup callbacks can still log after a deadline expires. When cleanup finishes, the Lifetime revokes these methods before notifying observers of the outcome. Calling a retained logging method then throws `LIFETIME_DISPOSED`.

## Failure and deadlines

A failed cleanup is never reported as a clean exit. A failed subtree cannot release its parent's resources, and providers of consumers that have not exited stay retained; independent branches keep cleaning up. Any release failure, including one from releasing a child or defer handle early, puts the whole Host into [quarantine](./transactions.md#quarantine): the direct caller receives the original failure, and the running command returns the quarantine result, or `onError` receives it when no command is running. Failed cleanups are never retried.

The Host blocks access to all services before it inspects an application error, and the unresolved obligation shares that record with the Host's errors. If two resources throw the same object, both failures count. Calling an early release handle again still returns its original error.

`shutdownDeadline` only ends a wait; it does not prove the work stopped. A `CancellationSignal` cannot terminate JavaScript, so hard termination needs Worker or process isolation. After a deadline the Engine keeps advancing the same shutdown: once borrows drain or consumers actually exit, it still performs the releases it had postponed. Late completions or failures update diagnostics and are reported, but they never restore availability or advance `stateRevision`.

A deadline belongs to one wait: the Engine waiting for an Instance to exit, or an application closing a child Lifetime. Children that leave with their parent share its deadline, so one hang produces a single `SHUTDOWN_TIMEOUT`. Expiry quarantines the Host.

`LifetimeSnapshot.unresolved` lists outstanding obligations in the order they failed. `kind` names the sort of registration, and `id` is its number within that Lifetime. A `shutdown` entry means that a wait expired or that its alarm could not start. It clears when shutdown actually finishes. If releasing the alarm fails, the entry and the parent's resources remain.

## Rebuilding resources for each value {#observe}

`observe(lifetime, source, observer)` makes resources follow a changing value. Each value owns one child Lifetime, and its resources are released completely before any are created for the next value.

```ts
import { observe } from "dougong";

observe(context.lifetime, endpoint, (url, lifetime) => {
  const connection = lifetime.use(connect(url));
  lifetime.spawn((signal) => connection.readUntilClosed(signal));
});
```

`source` is any `Readable` with `get()` and `subscribe()`, such as a [signal](./reactive.md), a contribution view or `host.diagnostics`.

- The first read and callback run synchronously. If either fails, the registered resources are released and the caller gets the original error.
- Changes during a switch merge into the latest value. A value that is `Object.is`-equal to the current one keeps the live resources.
- A later read or callback failure ends the observation and is reported once. A failed release follows [Failure and deadlines](#failure-and-deadlines), and nothing is created for the new value.
- While a sealed plugin waits for its consumers to exit, the current resources stay available and stop following changes.
- The callback must finish synchronously. Give asynchronous work to the child Lifetime it receives. Dispose the returned handle to end the observation early.
- Changes caused by reads, callbacks and switches must converge. For example, every switch changes `host.instances`, so a plugin cannot observe that view of its own Host.

## Cancellation reasons {#cancellation}

Cancellation can arrive between settlement and the continuation of an `await`. When only an active task may publish a result, call `signal.throwIfAborted()` after the last `await` and before writing or publishing. `waitForResult` from `dougong/advanced` can end the wait early. The application still owns reclamation of any resource that arrives late.

Each independent shutdown creates its own cancellation reason. Before the first cancellation listener runs, every live Lifetime and linked task in the closing subtree has received that reason. Previously cancelled tasks keep their original reason. To decide whether an operation was cancelled, use the signal that `spawn`, `run`, `track` or `acquire` passes to its callback. `lifetime.signal` is always the same object and stays aborted after the exit.

`isCancellationReason(signal, error)` holds only when the signal has aborted and the error is `signal.reason`, or an `AbortError` whose `cause` data property is that reason. The name `AbortError` alone is not proof of causation; custom adapters should preserve the real cancellation reason.

## Diagnostics

`host.instances.get()` lists every Instance the Host still owns, including generations that are preparing or shutting down. The `lifetime` of each row is a read-only projection of resource facts: task, interruption and borrow counts and outstanding obligations. Match `installation` and `generation` against the committed rows of `host.diagnostics.get().installations`, which carry a `generation` only while the Host runs.

## Uncancellable external operations

The example's [`acquireForLifetime`](https://github.com/Tangerg/dougong/blob/main/examples/src/retired-acquisition.ts) composes `spawn`, `defer` and `CancellationSignal` to separate waiting from reclamation. Before opening a resource, it checks that the release callback is callable and registers reclamation with the longer-lived operation owner. Once a generation accepts the resource, that generation releases it. If the generation exits first, the operation owner reclaims the late resource. A failed reclamation is an outstanding cleanup obligation, so the Host cannot report a normal stop.

## Native I/O {#native-io}

Keep the native controller at the application boundary. Forward the same reason and keep the subscription until the body finishes reading. A `finally` block releases the link on success, failure or cancellation.

```ts
import type { CancellationSignal } from "dougong";

async function readText(url: string, signal: CancellationSignal) {
  signal.throwIfAborted();
  const request = new AbortController();
  const link = signal.onAbort((reason) => request.abort(reason));
  try {
    const response = await fetch(url, { signal: request.signal });
    if (!response.ok) throw new Error(response.statusText);
    return await response.text();
  } finally {
    link[Symbol.dispose]();
  }
}
```
