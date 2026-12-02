# Lifetime and resources

Lifetimes compose into a resource tree. Each Instance creates a root; plugins create child owners through `child(label)`. The root view `context.lifetime` registers resources and tasks; only the Engine can stop the Instance. To end a group of operations early, retain the `ChildLifetime` returned by `child(label)`.

Create a resource domain with `createResourceAuthority()` at the application assembly boundary and pass it through the required `HostOptions.resourceAuthority` to every Host in that domain. Independently bundled copies of Core must receive the same authority object. This structural protocol does not depend on a Core copy's class identity, and Core does not select an implicit default domain.

```ts
import { createHost, createResourceAuthority } from "dougong";

const resourceAuthority = createResourceAuthority();
const applicationHost = createHost({ resourceAuthority, name: "application" });
const deliveryHost = createHost({ resourceAuthority, name: "delivery" });
```

ResourceAuthority arbitrates resource identity reservations and control handle provenance. Lifetime still owns actual tasks, resource release, and settlement. Sharing an authority does not permit multiple Lifetime owners: it gives Hosts and Core copies one place to reject competing adoption. Do not create a separate authority for each Host that shares resources. Different authorities declare independent domains and cannot inspect each other's raw objects; pass access across domains while leaving release with the original owner.

Host captures each authority method once with its original receiver. `claim`, `markControlHandle`, and returned claim-release callbacks must complete synchronously. A failed claim release retains a failed Lifetime obligation and quarantines the Host, even if the resource disposer already succeeded; neither operation is retried. If disposal-method capture and reservation rollback both fail, both errors remain in the retained failure. Task control registration completes before user work is scheduled, so failed registration cannot start unowned work.

Contribution views and subscriptions register their Store references directly as synchronous Lifetime cleanup. The Lifetime admits reference creation and owns its cleanup record before control registration can call application code. Early disposal and shutdown settle that same record without an external resource claim. Failed cleanup remains owned; repeated disposal rethrows its original cause without retrying cleanup, including when that cause is `undefined`. Rejected registration releases only its own reference and leaves other views intact. If registration and cleanup both fail, an `AggregateError` preserves both causes in that order.

A claim-release receipt starts one attempt. Reentrant calls cannot invoke the callback again; later calls reuse the completed outcome, including the same thrown failure. Successful receipts detach the resource and external release callback. Listeners and contributions enter their Lifetime before control registration calls application code, so reentrant shutdown can withdraw them. Failed registration immediately withdraws the publication; failed withdrawal remains the original Lifetime's obligation and cannot be published or withdrawn again.

Lifetime handles establish their owner identity before control registration calls application code. A registration callback can assign listeners and contributions to the new child. If registration rejects the child, it stops accepting work and begins shutdown immediately; its parent still joins the actual rollback, retaining any failed cleanup obligation. Successful shutdown detaches the authority and notification callbacks together, so a retained terminal handle cannot keep a Host alive through those collaborators.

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

A child Lifetime belongs to the parent that created it. Tasks, `defer`, `interrupt`, Event listeners, Contributions, and contribution view subscriptions with a Lifetime owner also return handles that control their original registration. Within one resource domain, `use` and `acquire` reject these handles regardless of which Lifetime or Core copy is targeted, including after the handle completes. Control handle provenance outlives the original operation. Call the handle's standard disposal method directly to end the original operation or unregister it without creating another release obligation.

Within one resource domain, an external resource object can also have only one Lifetime owner. Repeated `use`, competing `acquire` calls, and registration reentered through a disposal-method getter are rejected. Pending, timed-out, or failed cleanup keeps its original obligation; the same object can be adopted again only after the actual release succeeds. Give shared resources one explicit Lifetime and pass access through Service parameters.

`Symbol.dispose` must finish synchronously; use `Symbol.asyncDispose` for asynchronous release. A synchronous callback returning a Promise or another thenable is rejected with TypeError, and failed release remains owned by the original Lifetime; the rejected asynchronous result is still observed rather than left unhandled. Asynchronous results always follow standard Promise semantics.

Shutdown seals entry, withdraws publications and broadcasts cancellation, starts all interruptions and waits for them together, joins active work and acquisitions, then releases resources in reverse order. Use `interrupt` to break a blocking read and `defer` for final destruction that must wait for tasks to finish.

Closing entry and cancelling admitted work are distinct stages. Engine seals affected Instances before waiting for consumers in dependency order, so a provider may be sealed while its signal is still active. New `acquire` calls are rejected, but an acquisition already registered can complete and deliver its resource for a consumer's final flush. Only genuine cancellation of the original signal reclaims a late resource and rejects with that signal's original reason. Independent factory failures still propagate as errors.

Normal destructive changes and explicit child disposal reject while an affected foreground borrow is active. Quarantine has already revoked availability: once its consumers have actually exited, Engine starts that generation's shutdown and cancels its admitted foreground work. Interruptions can unblock that work, but final resource release still waits for it to settle. Such a generation is `disposing` while its borrow drains; a provider awaiting consumers stays `sealed` with its original signal active.

```ts
const connection = await lifetime.acquire(async (signal) => openConnection(signal));
lifetime.interrupt(() => connection.interruptRead());
lifetime.spawn((signal) => connection.readUntilClosed(signal));
```

After adoption, the returned Promise fulfills with the exact resource whose disposer the Lifetime captured.

The type parameter of `acquire<Result>` describes the factory's return type, and `Awaited<Result>` must satisfy `Resource`. Prefer inference for ordinary calls. An explicit type argument for an asynchronous factory includes `Promise`, such as `acquire<Promise<Connection>>`. Generic forwarding must also prove that the final result is a resource: `Result extends Resource` alone cannot exclude a disposable `Promise<number>` whose fulfillment is not a resource.

`Task<T>.result` is a `Promise<T>`. For a callback result type `Result`, `host.use` and `ContributionView.use` return `Promise<Awaited<Result>>`. Failures reject with their original reason. A result creates no resource owner and does not extend a borrow. Tasks and acquisitions start asynchronously after their obligations are registered; foreground borrow callbacks enter synchronously.

Cleanup failure cannot claim a clean exit. Lifetime retains failed releases and unfinished work, and Host `unresolved` projects retained execution generations. A child that has not exited prevents release of parent resources it may still use. Likewise, an unfinished consumer retains its transitive providers while independent branches continue safe cleanup. A foreground borrow also cannot be forcibly destroyed.

A cleanup failure through an early child or defer handle also quarantines the entire Host. Lifetime reports the release failure; Engine withdraws availability before capturing diagnostics and cleaning up independently safe branches. The direct caller receives the original release failure, while the Host error reporter receives the quarantine outcome. An Error getter cannot borrow a Service while its diagnostic is captured. Candidates being prepared or restored belong to the same shutdown and cannot commit after the fault.

A configured `shutdownTimeoutMilliseconds` must be positive and at most 2,147,483,647 ms (the native timer limit); omit it to wait without a deadline. A timeout ends waiting without proving the underlying work stopped. Engine continues the same retirement as borrowers finish and consumers actually exit successfully, including first releases that could not begin before the timeout. Failed cleanup is never automatically retried. Quarantine is terminal for the whole Host; late completion updates diagnostics without resuming service or advancing `stateRevision`. AbortSignal cannot forcibly terminate arbitrary JavaScript; that requires a real execution boundary. See [Application handling after quarantine](./transactions.md#quarantine) for incident handling and replacement preconditions.

A deferred foreground drain or an already expired consumer receipt does not hold the initial quarantine failure open. Unfinished ownership stays visible in diagnostics. If that continuing retirement later fails, the new failure updates the bounded diagnostics and reaches the Host error reporter without another health transition. A failure already returned through its owning shutdown receipt is not reported a second time.

A child Lifetime's shutdown deadline remains independent. Its expiry quarantines the entire Host even while the root is shutting down; cleanup finishing before the root deadline cannot make a stop or update succeed. Lifetime still joins the child's actual cleanup work, while Engine uses the failure's origin to maintain the single terminal quarantine. A timed-out child receipt cannot authorize releasing parent resources or Service providers early.

Lifetime `unresolved` distinguishes registered releases from shutdown waiting by `kind`. The `cleanup`, `interrupt`, and `publication` branches carry the original registration's numeric `id`. The `shutdown` branch describes the Lifetime's own waiting deadline and has no registration `id`. Narrow by `kind` before reading a registration identity.

Only the native AbortSignal state establishes cancellation. Dispatching an event named `abort` does not cancel a child scope or task and does not consume its subscription to genuine cancellation. The Lifetime propagates cancellation directly to its owned tasks and descendants. A public event listener that stops propagation cannot prevent that structural shutdown.

The `onAbort(signal, callback)` primitive from `dougong/advanced` requires a synchronous callback. A supported Promise or thenable result is observed before the protocol violation is rejected with TypeError. If the signal is already aborted, callback errors escape directly from `onAbort`; on later cancellation, they follow the native AbortSignal event error channel. Register interruptions or cleanup that must be awaited through `lifetime.interrupt` or `lifetime.defer`.

After successful shutdown, each Lifetime exposes its own already-aborted signal. A retained child handle no longer holds the original controller or its listeners, and another retired scope cannot notify listeners on this signal.

Each independent disposal creates its own cancellation reason; one tree-wide cancellation propagates the same reason to descendants. An operation should retain the signal it received at entry and use that signal to classify its cancellation. `spawn` and `acquire` already pass the corresponding signal to their callbacks. After successful disposal, a retained handle exposes an aborted signal detached from the old resource graph; it cannot reconstruct the reason identity of an earlier operation.

Tasks own background error reporting. Failures of `host.use` and contribution `use` propagate to their caller; do not rethrow the same outcome as another background failure. Task completion and borrow release follow settlement of the Promise returned to the caller. Lifetime task counts, interrupt counts, foreground counts and unresolved obligations are read-only projections of resource facts. Event listeners, snapshot subscribers and error callbacks receive no internal owner as their JavaScript `this`; use the explicit capabilities supplied to the plugin.

The `installations` collection from `host.diagnostics.get()` projects only committed Installations. A `running` row contains both the `generation` and `lifetime` of the same Instance. Both fields are `undefined` for `stopped` and `quarantined` rows. A `changing` row can retain both fields or have neither. The `pending` and `removed` states belong to Installation handles and do not appear in this committed collection.

`isCancellationReason(signal, error)` requires native cancellation and the same cancellation reason: either the error is `signal.reason` itself, or it is an Error named `AbortError` whose own data property `cause` is that reason. The latter covers interfaces such as Node's asynchronous timers that preserve the reason in a wrapper. The name alone cannot establish causality; a later cancellation never suppresses an independent failure. Custom adapters should preserve the actual cancellation reason instead of inferring its source from a name. Independent failures need no defensive wrapper.

For noncancellable external operations, the example `acquireForLifetime` separates a generation's wait from completion of the underlying operation: the generation can stop waiting while a longer-lived operations owner still joins and reclaims late results. This application policy composes `spawn`, `defer` and AbortSignal without hiding resource obligations from the kernel.

Each handoff shares one release attempt for its acquired resource. Even if a custom destination `defer` saves the cleanup callback before throwing, source reclamation and destination retirement only request or join that same release; failure retains the original obligation without retrying it. After destination registration returns successfully, the source withdraws its reclamation reservation, so later operations-owner retirement cannot release the transferred resource early. Successful release detaches the resource and disposer even when the destination retains its cleanup callback.

The example reserves reclamation with the operations owner before starting external work. Ownership transfers when the generation accepts the resource. If the operations owner retires before transfer, or the generation has retired or refuses registration, the operations owner reclaims it. A factory rejection is a task failure; failure to reclaim a returned resource remains a cleanup obligation and prevents a successful Host shutdown.

Public publication handles and Lifetime shutdown use the same withdrawal record. Only successful synchronous withdrawal detaches the obligation. Failures propagate with their original cause and remain owned by the child; parent diagnostics expose a bounded error snapshot.
