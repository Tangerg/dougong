# Planning and execution

Every installation change goes through `ChangeSet → Plan → apply`. `start` and `stop` compile to the same Engine transition.

```ts
const change = host.change();
change.replace(installation, { plugin: nextPlugin, configuration: nextConfiguration });
const plan = await host.plan(change);
inspectBeforeApplying(plan.report);
const result = await host.apply(plan);
console.log(result.stateRevision, result.affectedInstallations);
```

## Planning {#planning}

`host.plan(change, signal?)` checks Groups and Service bindings, validates new or changed configuration in change order, computes the affected scope and produces a read-only [`PlanReport`](../reference/core-api.md#plan-report). Planning runs no setup, acquires no resources and publishes no listeners, so schema validators should have no external side effects. When the declarations are invalid, `plan()` rejects; Core only issues executable Plans.

If another operation commits while validation is pending, planning rejects with [`PLAN_STALE`](../reference/errors.md), or with [`HOST_QUARANTINED`](../reference/errors.md) on quarantine, without waiting for the validator. Aborting `signal` rejects the planning call with its reason. In each case the draft's pending installations become `removed`; create a new change against the current Host.

A Plan can be used once, only by the Host that issued it, and only at the `stateRevision` it was issued for. apply checks all three before any side effect. The report is data; copying it never regains execution authority.

## Execution and results {#execution}

apply first checks the affected generations for foreground borrows. If any exist, it rejects with [`HOST_BUSY`](../reference/errors.md) without side effects and without consuming the Plan; once the work ends and the revision is unchanged, apply it again. Do not wait, inside a borrowed Service callback, for a change that removes that Service.

Once admitted, the Engine seals the affected generations, retires them in dependency order and prepares candidate Instances. A setup starts as soon as its own providers are ready and never waits for unrelated ones. When every candidate is ready, listeners, contributions, Services and origins are published together. Once you can read a new `stateRevision` after a successful commit or restoration, diagnostics reflect that revision, running Services are available and the previous Plan's `revisionSignal` has aborted. A stopped Host only commits declarations and runs setup on the next `start()`.

When you change configuration or replace an implementation, Core keeps the committed bindings if the ordered lists of provided and required Service IDs stay the same and each requirement keeps its optionality. Plugins can rename input and output fields or change ExtensionPoints. Each setup receives dependencies under the names in its own declaration. Affected running plugins still restart.

| Result | What the caller observes |
| --- | --- |
| Success, including no change | Resolves `{ stateRevision, affectedInstallations }`; the revision is unchanged when nothing changed |
| Rejected before execution | Rejects with an error code; a classified result has `details.outcome` `rejected` |
| A candidate failed and the previous declarations were restored | Rejects with [`TRANSITION_FAILED`](../reference/errors.md) and `details.outcome` `restored` |
| Safe restoration was impossible | Rejects with `details.outcome` `quarantined`; see [quarantine](#quarantine) |

After a candidate fails, the Engine cleans up the candidates and rebuilds the previous declarations from their validated configuration. Restoration creates new Instances; it never revives released objects. Atomicity covers framework-published state only: network requests or file writes already made by a plugin are not rolled back.

`apply(plan, signal?)` and `start(signal?)` can be cancelled. Cancelled while queued, the Plan stays usable. Once execution begins, the abort reaches the Lifetimes being prepared and the Engine follows the failure path, ending `restored` or `quarantined`. A restored cancellation carries the original reason in `cause`. If setup also fails independently before recovery, `cause` reports that failure and the transaction counts as failed. An abort after publication starts cannot change the result. Use `isRestoredCancellation(signal, error)` to recognize a restored cancellation and `isCancellationReason(signal, error)` to recognize one before execution.

When a setup fails or the caller cancels, the Engine seals every setup still running. Their Lifetimes, children and linked tasks receive the same reason before any of their cancellation listeners run. No further setup starts, even when a setup triggers the cancellation synchronously. The Engine joins work already underway. Providers that are ready remain available for consumer cleanup.

While a start or change is unsettled, `stop()` and `host[Symbol.asyncDispose]()` reject with `HOST_BUSY` so setup or cleanup callbacks cannot wait on themselves. Abort the execution request you hold, then await its result.

Each optional `ScheduleDeadline` starts a fresh alarm and returns a `Disposable` synchronously. Call `expire` when the deadline arrives. The library disarms the alarm when that phase ends. Omission means no deadline. Neither option limits a normal start.

A scheduler may call `expire` before it returns. That expiry takes effect only after the library validates the returned handle. If the scheduler throws or returns an invalid handle, the caller receives the registration failure. Repeated calls and calls after disarming have no effect.

| Host option | Bounds |
| --- | --- |
| `shutdownDeadline` | Each wait for an Instance or child Lifetime to exit, not a total for the whole Host |
| `restorationDeadline` | The whole preparation phase that rebuilds previous declarations after a failure |

A deadline only ends the wait: the real obligations stay retained and the Host is quarantined. For an uncooperative restoration setup to end in a failure receipt, set both budgets.

Application code can use a native timer or its own scheduler. A timer adapter must check the delay against the runtime's limits before starting the alarm.

```ts
import { createHost, type ScheduleDeadline } from "dougong";

function afterMilliseconds(delay: number): ScheduleDeadline {
  if (!Number.isFinite(delay) || delay <= 0 || delay > 2 ** 31 - 1)
    throw new RangeError("Invalid timer delay");
  return (expire) => {
    const timer = setTimeout(expire, delay);
    return { [Symbol.dispose]: () => clearTimeout(timer) };
  };
}

const host = createHost({
  shutdownDeadline: afterMilliseconds(5000),
  restorationDeadline: afterMilliseconds(10000),
});
```

## Application handling after quarantine {#quarantine}

When cleanup or restoration fails and the Engine can no longer vouch for the whole execution graph, the Host becomes `quarantined`. **This is terminal for the whole Host: there is no way to lift quarantine, recover in place or retry cleanup automatically.** [Design rationale](../reference/architecture.md#quarantine)

A quarantined Host keeps releasing whatever is still safe to release. Each failure is delivered once:

- A command returns every failure that occurs while it runs. After the other releases finish or time out, it rejects with [`HOST_QUARANTINED`](../reference/errors.md). `cause.errors` lists each failure in the order it occurred, and `details.phase` says whether the command was interrupted at `stop`, `prepare` or `restore`.
- When no command is running, `onError` receives the same report with `details.phase` `release`.
- Failures that occur after the report go to `onError` one by one, each with its original error as `cause`.

| After quarantine | Behavior |
| --- | --- |
| `host.diagnostics.get()` | Reads status and errors; late failures are appended to `error.errors` |
| `host.instances.get()` | Reads the retained Instances and their obligations |
| `subscribe()` on either view | Observes late progress and ends automatically after all obligations finish and the final notification is delivered |
| `installation(id)`, `group(id)` | Read retained identities and origins; they confer no execution authority |
| `change()`, `plan()`, `apply()`, `start()`, `stop()`, `[Symbol.asyncDispose]()` | Reject with [`HOST_QUARANTINED`](../reference/errors.md) |
| `host.use()` | Rejects with `HOST_QUARANTINED` |
| `host.useSync()` | Throws `HOST_QUARANTINED` synchronously |
| `host.contributions(point)` | New calls throw `HOST_QUARANTINED` synchronously, even for a point with an existing view |
| `get()` on an existing Host view | Tracks withdrawals and keeps its final snapshot readable after sealing |
| An existing Host view before sealing | `retain(entry)` returns `undefined`. `use(entry, callback)` rejects with `CONTRIBUTION_UNAVAILABLE`. New subscriptions can still observe late progress |
| An existing Host view after sealing | `retain` and `subscribe` throw `LIFETIME_DISPOSED`. `use` rejects with the same code |

The Engine blocks new borrows on every generation before reporting quarantine. Existing borrowers must still return their leases. Host views seal once all outstanding obligations finish and the final notifications have been delivered. A plugin's own views close with their Lifetime.

Unplanned ChangeSets are revoked and their uncommitted Installations become `removed`. Check `host.status` or the diagnostic snapshot's `status` for availability. A failed borrow, an empty contribution list or an empty `host.instances` alone cannot establish Host health.

Handle it at the boundary that manages the Host:

1. Stop dispatching requests to it and mark the affected features unavailable. Do not replay apply, start, stop or Platform activation.
2. Save `host.diagnostics.get()`, `host.instances.get()` and the failure results, recording installation, generation, phase and outstanding obligations.
3. Let the real owner of the executor reclaim the old boundary. A plugin in a Worker or process is terminated by its supervisor; code in the same realm that cannot be shown to have stopped cannot be taken over safely by creating a new Host.
4. After confirming that exclusive external resources can be taken over, create a new Host from the declarations, configuration or Artifact selection the application kept. Diagnostic snapshots contain no configuration or modules and are not a recovery image.

Put features that need independent availability on different Hosts in advance, and pair them with real execution isolation when forced termination is required.
