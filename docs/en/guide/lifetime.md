# Lifetime and resources

Lifetimes compose into a resource tree. Each Instance creates a root; plugins create child owners through `child(label)`. The root view `context.lifetime` registers resources and tasks; only the Engine can stop the Instance. To end a group of operations early, retain the `ChildLifetime` returned by `child(label)`.

| Primitive | Guarantee |
| --- | --- |
| `use(resource)` | Captures the standard disposer and returns the resource after registration |
| `defer(cleanup)` | Registers final cleanup and returns an early-disposal handle |
| `child(label)` | Creates a child owned by the parent tree |
| `spawn(task)` | Starts cancellable background work; `result` fulfills with the task's result, and a failure also reaches the Host reporter |
| `run(task, signal?)` | Runs owned work for its caller; shutdown or the caller's `signal` cancels it, and shutdown joins it. The returned Promise fulfills with the task's result; only that Promise rejects, including when admission fails, and the Host reporter never sees the failure |
| `acquire(factory)` | Reserves ownership before creation; the returned Promise fulfills with the adopted resource |
| `interrupt(interruptWork)` | Registers an interruption required before draining work |
| `signal` | Cooperative cancellation |
| `child[Symbol.asyncDispose]()` | Closes the child subtree you created and joins its single shutdown |

A child Lifetime belongs to the parent that created it. Tasks, `defer`, `interrupt`, Event listeners, Contributions, and contribution view subscriptions with a Lifetime owner also return handles that control only their original registration. `use` and `acquire` refuse to adopt these control handles, whether or not the operation has finished; calling a handle's standard disposal method ends the original operation or registration early without creating a second release obligation.

An external resource object has one Lifetime owner at a time. Both `use` and `acquire` reserve that identity before reading the disposal method. A getter that offers the resource to another Lifetime receives the same duplicate-ownership error as any competing caller. While release is pending, has timed out or has failed, the original owner keeps the obligation; the object can be adopted again only after its release actually succeeds. Hand a shared resource to one explicit Lifetime and pass its use through Service parameters.

`Symbol.dispose` must finish synchronously; use `Symbol.asyncDispose` for asynchronous release. A synchronous callback returning a Promise or another thenable is rejected with TypeError, and failed release remains owned by the original Lifetime; the rejected asynchronous result is still observed rather than left unhandled. Asynchronous results always follow standard Promise semantics.

Shutdown seals entry, withdraws publications and broadcasts cancellation, starts all interruptions and waits for them together, joins active work and acquisitions, then releases resources in reverse order. Use `interrupt` to break a blocking read and `defer` for final destruction that must wait for tasks to finish.

Closing entry and cancelling admitted work are distinct stages. Engine seals affected Instances before waiting for consumers in dependency order, so a provider may be sealed while its signal is still active. New `acquire` calls are rejected, but an acquisition already registered can complete and deliver its resource for a consumer's final flush. Only genuine cancellation of the original signal reclaims a late resource and rejects with that signal's original reason. Independent factory failures still propagate as errors.

For native Promises from the current runtime, plugin setup, acquisition, owned tasks and cleanup wait for the receipt to settle. Use `lifetime.track(start)` when the application needs the original SDK object and its methods.

Host changes reject with `HOST_BUSY` while an affected foreground borrow is active. Explicit child disposal seals ingress and withdraws publications immediately, then waits for existing borrows to finish. Quarantine has already revoked availability: once its consumers have actually exited, Engine starts that generation's shutdown and cancels its admitted foreground work. Interruptions can unblock that work, but final resource release still waits for it to settle. Such a generation is `disposing` while its borrow drains; a provider awaiting consumers stays `sealed` with its original signal active.

```ts
const connection = await lifetime.acquire(async (signal) => openConnection(signal));
lifetime.interrupt(() => connection.interruptRead());
lifetime.spawn((signal) => connection.readUntilClosed(signal));
```

After adoption, the returned Promise fulfills with the exact resource whose disposer the Lifetime captured.

The type parameter of `acquire<Result>` describes the factory's return type, and `Awaited<Result>` must satisfy `Resource`. Prefer inference for ordinary calls. An explicit type argument for an asynchronous factory includes `Promise`, such as `acquire<Promise<Connection>>`. Generic forwarding must also prove that the final result is a resource: `Result extends Resource` alone cannot exclude a disposable `Promise<number>` whose fulfillment is not a resource.

`Task<T>.result` is a `Promise<T>`. For a callback result type `Result`, `host.use` and `ContributionView.use` return `Promise<Awaited<Result>>`. Failures reject with their original reason. A result creates no resource owner and does not extend a borrow. Tasks and acquisitions start asynchronously after their obligations are registered; foreground borrow callbacks enter synchronously.

Cleanup failure cannot claim a clean exit. Lifetime retains failed releases and unfinished work, and Host `unresolved` projects retained execution generations. A child that has not exited prevents release of parent resources it may still use. Likewise, an unfinished consumer retains its transitive providers while independent branches continue safe cleanup. A foreground borrow also cannot be forcibly destroyed.

A cleanup failure through an early child or defer handle also quarantines the entire Host. Lifetime reports the release failure; Engine withdraws availability before capturing diagnostics and cleaning up independently safe branches. The direct caller receives the original release failure, while the Host error reporter receives the quarantine outcome. Candidates being prepared or restored belong to the same shutdown and cannot commit after the fault.

A configured `shutdownTimeoutMilliseconds` must be positive and at most 2,147,483,647 ms (the native timer limit); omit it to wait without a deadline. A timeout ends waiting without proving the underlying work stopped. Engine continues the same retirement as borrowers finish and consumers actually exit successfully, including first releases that could not begin before the timeout. Failed cleanup is never automatically retried. Quarantine is terminal for the whole Host; late completion updates diagnostics without resuming service or advancing `stateRevision`. AbortSignal cannot forcibly terminate arbitrary JavaScript; that requires a real execution boundary. See [Application handling after quarantine](./transactions.md#quarantine) for incident handling and replacement preconditions.

A deferred foreground drain or an already expired consumer receipt does not hold the initial quarantine failure open. Unfinished ownership stays visible in diagnostics. If that continuing retirement later fails, the new failure updates the diagnostics and reaches the Host error reporter without another health transition. A failure already returned through its owning shutdown receipt is not reported a second time.

A child Lifetime's shutdown deadline remains independent. Its expiry quarantines the entire Host even while the root is shutting down; cleanup finishing before the root deadline cannot make a stop or update succeed. Lifetime still joins the child's actual cleanup work, while Engine uses the failure's origin to maintain the single terminal quarantine. A timed-out child receipt cannot authorize releasing parent resources or Service providers early.

The first quarantine snapshot includes the child Lifetime's `shutdown` record when its deadline triggers quarantine. Lifetime `unresolved` distinguishes registered releases from shutdown waiting by `kind`. The `cleanup`, `interrupt`, and `publication` branches carry the original registration's numeric `id`. The `shutdown` branch describes the Lifetime's own waiting deadline and has no registration `id`. Narrow by `kind` before reading a registration identity.

The Lifetime propagates cancellation directly to its owned tasks and descendants rather than through event listeners on its public signal.

The `onAbort(signal, callback)` primitive from `dougong/advanced` requires a synchronous callback. A Promise or other thenable result is observed before the protocol violation is rejected with TypeError. If the signal is already aborted, callback errors escape directly from `onAbort`; on later cancellation, they follow the native AbortSignal event error channel. Register interruptions or cleanup that must be awaited through `lifetime.interrupt` or `lifetime.defer`.

After successful shutdown, each Lifetime exposes its own already-aborted signal. A retained child handle no longer holds the original controller or its listeners, and another retired scope cannot notify listeners on this signal.

Each independent disposal creates its own cancellation reason; one tree-wide cancellation propagates the same reason to descendants. An operation should retain the signal it received at entry and use that signal to classify its cancellation. `spawn` and `acquire` already pass the corresponding signal to their callbacks. After successful disposal, a retained handle exposes an aborted signal detached from the old resource graph; it cannot reconstruct the reason identity of an earlier operation.

A Lifetime revokes the event, contribution and logging methods it exposes. These methods do not count toward the snapshot’s `cleanups`. Cleanup callbacks can still log. Once shutdown work settles, retained log methods expire even if a child failure prevented parent cleanup. A timeout alone leaves logging available to cleanup still in progress.

Tasks own background error reporting. Failures of `host.use` and contribution `use` propagate to their caller; do not rethrow the same outcome as another background failure. Task completion and borrow release follow settlement of the Promise returned to the caller. Lifetime task counts, interrupt counts, foreground counts and unresolved obligations are read-only projections of resource facts. Event listeners, snapshot subscribers and error callbacks receive no internal owner as their JavaScript `this`; use the explicit capabilities supplied to the plugin.

The `installations` collection from `host.diagnostics.get()` projects only committed Installations. A `running` row contains both the `generation` and `lifetime` of the same Instance. Both fields are `undefined` for `stopped` and `quarantined` rows. A `changing` row can retain both fields or have neither. The `pending` and `removed` states belong to Installation handles and do not appear in this committed collection.

`isCancellationReason(signal, error)` requires native cancellation and the same cancellation reason: either the error is `signal.reason` itself, or it is an Error named `AbortError` whose own data property `cause` is that reason. The latter covers interfaces such as Node's asynchronous timers that preserve the reason in a wrapper. The name alone cannot establish causality; a later cancellation never suppresses an independent failure. Custom adapters should preserve the actual cancellation reason instead of inferring its source from a name. Independent failures need no defensive wrapper.

For noncancellable external operations, the example `acquireForLifetime` separates a generation's wait from completion of the underlying operation: the generation can stop waiting while a longer-lived operations owner still joins and reclaims late results. This application policy composes `spawn`, `defer` and AbortSignal without hiding resource obligations from the kernel.

The example uses two Lifetimes supplied by a Host. The operations Lifetime reserves cleanup before starting the acquisition. Once the destination accepts the cleanup, it owns disposal. If the destination seals while the acquisition is pending, the operations Lifetime reclaims the resource and records any release failure in its shutdown diagnostics.

The example reserves reclamation with the operations owner before starting external work. Ownership transfers when the generation accepts the resource. If the operations owner retires before transfer, or the generation has retired or refuses registration, the operations owner reclaims it. A factory rejection is a task failure; failure to reclaim a returned resource remains a cleanup obligation and prevents a successful Host shutdown.

Public publication handles and Lifetime shutdown use the same withdrawal record. Only successful synchronous withdrawal detaches the obligation. Failures propagate with their original cause and remain owned by the child; parent diagnostics expose an error snapshot.
