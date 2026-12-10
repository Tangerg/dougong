# Core API reference

The main `dougong` package is the actual kernel. Its default surface exposes one explicit execution model. This page records public protocols; [Architecture and design rationale](./architecture.md) explains boundaries and trade-offs, and [Planning and execution](../guide/transactions.md) covers calling and incident handling.

## Public exports

| Responsibility | Exports |
| --- | --- |
| 契约 / Contracts | `service`, `extensionPoint`, `event`, `optional`, `ContractKind`, `ContractValue`, `Service`, `ExtensionPoint`, `Event`, `OptionalService`, `Requirement` |
| 插件 / Plugins | `definePlugin`, `describePlugin`, `PluginDescriptor`, `PluginConfigurationDescriptor`, `PluginDescriptionOptions`, `Plugin`, `PluginAuthoring`, `AnyPlugin`, `PluginContext`, `Requirements`, `Provisions`, `ResolvedRequirement`, `ResolvedRequirements`, `ProvidedServices`, `InstanceMetadata` |
| 安装与计划 / Installation and planning | `ChangeSet`, `Group`, `Installation`, `InstallationDeclaration`, `InstallationOrigin`, `Plan`, `PlanReport`, `BindingReport`, `InstallationImpact`, `PlanOperation`, `DeclarationSnapshot`, `captureConfiguration`, `ConfigurationValue`, `ReadonlyConfiguration` |
| 运行 / Execution | `createHost`, `Host`, `HostOptions`, `ApplyResult`, `HostStatus`, `InstallationState` |
| 资源 / Resources | `LifetimeContext`, `ChildLifetime`, `Task`, `Cleanup`, `BackgroundTask`, `LifetimePhase`, `LifetimeSnapshot`, `UnresolvedObligation`, `Resource`, `Awaitable`, `disposeSymbol`, `asyncDisposeSymbol` |
| 事件与贡献 / Events and contributions | `Contribution`, `ContributionEntry`, `ContributionLease`, `ContributionView`, `RetainedContribution`, `ContributionOperations`, `EventListener`, `EventArguments`, `EventOperations` |
| 观察与错误 / Observation and errors | `HostSnapshot`, `InstallationSnapshot`, `GroupSnapshot`, `SnapshotView`, `Logger`, `DougongError`, `ConfigurationValidationError`, `RecordedFailure`, `isError`, `isCancellationReason`, `isRestoredCancellation`, `ErrorSnapshot`, `ErrorDetails` |

A shared reader can call `retainContributions(view, select, onChange)`. Its `RetainedContributions` handle keeps a stable array until the source publishes. The reader binds `get`, `subscribe` and `retain` from one source when it attaches. Those three methods are sufficient to construct it. To switch sources, dispose the old reader and call `retainContributions` with the new source. Before borrowing, the reader captures the own array elements returned by `get()`. It calls `retain` once per distinct Installation and key pair and skips unavailable entries. Each lease supplies one value and the disposal method captured with it. The selector receives a frozen array of `RetainedContribution` records, each with `installation`, `key` and `value`, and returns the records to keep in display order. `get()` returns those records.

`onChange` runs as the source's snapshot subscriber after the held leases are returned, so it must finish synchronously; the source reports its failures like any subscriber's. Disposing the handle returns all selected leases and releases the source subscription, selector and change callback. A recursive read of a selection in progress is rejected. If the source publishes again or the handle closes during selection, that read throws and returns its temporary leases. Each release is attempted once even if another throws. A single failure is rethrown unchanged. Multiple failures are collected in an `AggregateError`, with the original selection or unsubscribe error first.

If returning the previous selection’s leases triggers more publications, the reader receives one notification after those releases finish. Closing the reader during release withdraws that notification.

A plugin receives a `LifetimeContext` with work and resource registration capabilities. Its `child(label)` returns a `ChildLifetime` the caller may dispose. Only the Engine can stop the entire Instance.

`LifetimeContext.track(start)` calls `start(signal)` synchronously and returns the original Promise, including any operation-specific methods. Shutdown aborts the signal and waits for settlement before releasing ordinary resources. The caller receives operation failures. A native Promise decorated with receipt or retry methods retains its identity. Shutdown joins its actual settlement. Adapt a structural thenable with `Promise.resolve` before tracking it.

`LifetimeContext.acquire(factory)` fulfills with the adopted resource.

Contract identities use their own data fields. A token from another JavaScript realm can supply a provision, declare a requirement or identify a borrow with the same `kind` and `id`. Each kind is its own namespace, so a Service, an Event and an ExtensionPoint may share an `id`.

## Plugin declarations

`Plugin<Configuration, Requires, Provides, ConfigurationInput>` pairs the actual `requires` and `provides` declarations with `setup`. Nonempty mappings require their declaration fields, and callbacks cannot infer undeclared dependencies or provisions. Mappings accept only finite, definite, required string keys; an individual Service token in `provides` cannot independently choose a union branch either. Define complete Plugins before selecting between branches. Declare optional Services with `optional(token)` rather than optional alias fields.

Without a `configuration` schema, `ConfigurationInput` must be directly assignable to `Configuration`; ordinary callers declare the same configuration type for both. Incompatible input and output require an actual Standard Schema: installation accepts its input, and `setup` receives a deeply readonly view of its output. Use `PluginAuthoring<...>` when annotating the input to `definePlugin`.

Use `ReadonlyConfiguration<T>` for the deeply readonly view of captured configuration data.

`AnyPlugin` is an erased declaration boundary and proves no particular configuration or Service value type. Loaders use `capturePluginDeclaration` from `dougong/advanced` to accept unknown module data without asserting it to a concrete `Plugin<...>`.

`PluginAuthoring<Configuration, Requires, Provides, ConfigurationInput>` is the unbranded declaration accepted by `definePlugin`. Context adapters can derive their authoring fields with `Pick<PluginAuthoring<void, Requires, Provides>, "name" | "requires" | "provides">` and their setup result with `ReturnType<PluginAuthoring<void, Requires, Provides>["setup"]>`, then pass the composed Core declaration to `capturePluginDeclaration`. Keep `NoInfer` on callback dependency and provision types so setup cannot invent undeclared contracts. The adapter owns its added context; Core continues to own declaration capture, graph transitions and Lifetime shutdown. It must not cast a callback requiring extra context directly to `Plugin`.

## Host and installation

`start(signal?)` and `apply(plan, signal?)` can cancel candidate preparation. Cancellation before execution does not consume a Plan. Cancellation during execution joins candidate cleanup and recovery, distinguishing `restored` from `quarantined`; it does not merely abandon an outer Promise. Cancellation after commit cannot rewrite the outcome. `stop()` and standard asynchronous disposal still reject busy during execution to prevent callback self-waits; applications retain and cancel the original request signal. See [Execution and results](../guide/transactions.md#execution-and-results).

`createHost()` creates an empty, stopped Host at revision zero. The optional `HostOptions` fields configure its name, logging, error reporting and deadlines. Optional `shutdownTimeoutMilliseconds` bounds each Lifetime's shutdown wait, while `restorationTimeoutMilliseconds` bounds preparation when reconstructing previous declarations after a failure; neither falls back to the other or limits normal startup. Installation IDs are unique within a Host. Group IDs are stable identities declared by the application.

`change.install(id, declaration, group?)` creates an Installation at its permanent ID and Group. The same `InstallationDeclaration<P>` supplies the Plugin, configuration input and optional origin to both `install` and `replace`. A Plugin whose schema requires input also requires the declaration’s `configuration` field. Planning validates it once and retains the output for setup, restart and rollback.

`setup` receives a deeply readonly view of configuration output: record fields, nested objects, arrays and tuples cannot be changed. Callers may still supply ordinary mutable input; Core captures the input and validated output without granting the Plugin write access to that data. Schema input and original output types retain their distinct meanings, and explicit configuration types without a schema follow the same readonly rule. Types preserve ordinary interfaces, unions and optional fields. Finite numbers, dense arrays and plain data objects remain requirements checked by the runtime capture boundary.

When a choice determines both a Plugin and its input, keep them in one declaration. Each branch retains its own configuration type.

```ts
const declaration: InstallationDeclaration<typeof textPlugin | typeof numberPlugin> = useText
  ? { plugin: textPlugin, configuration: "text" }
  : { plugin: numberPlugin, configuration: 42 };
const installation = change.install("selected", declaration);
```

`change.configure(installation, input)` keeps the current Plugin and origin. For an `Installation<First | Second>`, the input must satisfy both possible Plugins. A single Plugin with a `string | number` input accepts either type.

Install the declaration returned by `definePlugin`. TypeScript keeps its configuration input invariant and drops its captured identity on object spread. Pass a spread through `definePlugin` again, even when changing only the name. Loaders can validate unknown input with `capturePluginDeclaration` and install the resulting `AnyPlugin`. Installation, replacement and description check the captured object identity at runtime. When receiving a Plugin from another copy of Core, call the local capture factory first.

`change.replace(installation, { plugin, configuration, origin })` keeps the installation identity and group. The new Plugin determines the input contract, just as it does at installation. Supply required configuration explicitly. Omitting optional configuration passes `undefined` to the schema so it can apply a default. Omitting `origin` clears the previous origin.

A generic adapter can forward `InstallationDeclaration<P>` directly and return the precise `Installation<P>` handle. The bound command can also be passed as `change.install`.

```ts
function stage<P extends AnyPlugin>(
  change: ChangeSet,
  id: string,
  declaration: InstallationDeclaration<P>,
): Installation<P> {
  return change.install(id, declaration);
}
```

```ts
const change = host.change();
const group = change.group("workspace");
const installation = change.install("search", { plugin, configuration }, group);
await host.apply(await host.plan(change));
await host.start();

const next = host.change();
next.configure(installation, nextConfiguration);
const plan = await host.plan(next);
await host.apply(plan);

const remove = host.change();
remove.removeGroup(group);
await host.apply(await host.plan(remove));
await host.stop();
```

`installation(id)` and `group(id)` query committed declarations. Installation exposes read-only `id`, `groupId`, `status` and `origin`; Group exposes `id` and `parentId`. A committed Installation's `status` and `origin` change only together with `host.stateRevision` or `host.status`; diagnostics also notify for execution activity between commits, such as borrows. ChangeSet expresses every mutation. `Plan.report.operations` distinguishes the commands with `configure` and `replace`.

In a Host snapshot, each group contains `id` and `parentId`. Read its direct members from `snapshot.installations.filter(item => item.groupId === group.id)`.

`host.use(token, callback)` borrows a currently committed Service and returns `Promise<Awaited<Result>>` for the callback's result type `Result`; failures retain their original rejection reason. `host.contributions(token)` exposes a contribution view. `host.diagnostics.get()` reads a stable Host snapshot and `host.diagnostics.subscribe()` observes invalidation. Filter `snapshot.bindings` by `installation` for one consumer. Standard `[Symbol.asyncDispose]` joins stop.

## Execution and diagnostics

Host states are `stopped`, `starting`, `running`, `changing`, `stopping` and `quarantined`. Quarantine is terminal for the entire Host, with no in-place recovery. See [Application handling after quarantine](../guide/transactions.md#quarantine) for operation boundaries and replacement preconditions. `Plan.report` is serializable and contains no modules, functions, real configuration payloads or mutable runtime objects. Lifetimes inside `HostSnapshot` are plain data snapshots too.

Subscriptions share `get/subscribe`, do not replay and use standard Disposable cancellation. `ContributionView.use(entry, callback)` borrows the contribution owner and also returns `Promise<Awaited<Result>>`; `get()` exposes only a frozen, ordered list of `ContributionEntry` records, each naming the contributing `installation` and its `key`. An entry is data: a copy names the same contribution. Invoke handlers inside `use`. A reader that must hold a value across synchronous renders calls `retain(entry)`, which returns a frozen `ContributionLease` with `value` and `[Symbol.dispose]`. It returns `undefined` when the entry is unpublished or withdrawn, or its provider is closed to new work. A lease keeps its owner busy exactly like an unfinished `use`: Host transitions affecting the owner reject with `HOST_BUSY`, and explicit child disposal withdraws the subtree immediately, then waits for outstanding leases. Release a lease when its contribution disappears from the snapshot. Release immediately drops its reference to the value. Reading that lease’s `value` then throws `LIFETIME_DISPOSED`. Borrow through the view again for a later use. A lease is a control handle and cannot be adopted with `lifetime.use`. `EventOperations.on/emit` supports synchronous or asynchronous listeners; emit awaits all results and aggregates failures, borrowing each listener's owner until completion. `ContributionOperations.add` registers owned contributions.

An update to a contribution from an unaffected owner during a Host transition becomes visible with the next contribution snapshot. Until publication, `use` and `retain` borrow the previously published value from that owner.

Callbacks passed to `SnapshotView.subscribe` and `batchSnapshotNotifications` must finish synchronously. Public types reject direct Promise, PromiseLike, objects whose `then` may be callable, and unions containing these asynchronous branches; ordinary synchronous results and data objects containing Promises remain valid. Dynamic inputs and callbacks whose return type was already erased to `() => void` still rely on runtime validation, which cannot retract an asynchronous continuation that has begun. Start background work explicitly with `Lifetime.spawn` from the synchronous notification.

The `SnapshotPublisher` error reporter must also finish synchronously and perform reporting side effects without returning a business result. If a shorthand callback returns the count from `Array.push`, use a block without a return, such as `error => { errors.push(error); }`. A synchronous reporter failure is preserved together with the original subscriber failure; dynamic inputs still pass through the runtime synchronous check.

A subscriber failure goes to its publisher's error reporter. The reporter is the last boundary: if it fails as well, both errors are combined in an `AggregateError` and reported as an uncaught error in a separate microtask. The failure never propagates through whichever operation delivered the notification and cannot replace an outcome that is already settled.

`ErrorDetails` carries outcome, phase, stateRevision and optional installation, contract, dependency path and impact. `RecordedFailure` is a diagnostic projection detached from resource graphs; direct callers still receive the cause of the original rejection.

`isCancellationReason` uses the native signal's reason identity. An arbitrary error with the same name is not cancellation; an `AbortError.cause` data property holding that reason also establishes the relation. See [Lifetime and resources](../guide/lifetime.md) for the full contract.

`isRestoredCancellation(signal, error)` recognizes only a `TRANSITION_FAILED` receipt with the original transaction's `restored` outcome and a direct cause that matches `isCancellationReason`. It does not search arbitrary cause chains or suppress cleanup, restoration, quarantine or independent failures. Pre-execution cancellation retains the original signal reason and uses `isCancellationReason`. This read-only classifier does not stop a Host, release external resources or authorize replacement; applications still join their original lifecycle operations.

`apply`, `start` and `stop` resolve with an immutable `ApplyResult` containing `stateRevision` and `affectedInstallations`; failure rejects. A no-op preserves the revision and returns an empty affected list. The result contains no constant success discriminator.

Host options are optional. An explicit `name` must be a nonempty string with no leading or trailing whitespace. Declaration, configuration and provided-service records accept null prototypes and native Object prototypes from other realms. Configuration capture freezes its result and rejects cycles. `context.logger`, `context.events` and `context.contributions` expose standalone functions that the plugin may pass to another function, like the Host operations and `context.lifetime`. Revoking them belongs to the Instance: they are Core-owned scopes and cannot be adopted as resources.

The Host receives `HostOptions.log(record)`. Each `HostLogRecord` contains the level, message and application details. Plugin records carry their original `InstanceMetadata` in `instance`. Core records omit that field. Plugin code calls the four synchronous `context.logger` methods. Applications can receive asynchronous Host errors through `onError`. If a supplied reporter fails, `log` receives both the original error and the reporting failure. The terminal log sink is called once per report. Platform and other integrations can pass `host.reportError` directly as their error callback.

## Advanced composition primitives

Use `dougong/advanced` for adapters and domain extensions. These primitives expose neither the Engine nor a mutable installation registry.

| Primitive | Responsibility |
| --- | --- |
| `SnapshotPublisher` | The reader receives its last successful value, initially `undefined`. Invalidation keeps the snapshot lazy: the next `get()` reads once, however many invalidations preceded it. |
| `batchSnapshotNotifications` | Group publications in one synchronous callback and deliver their notifications when it returns. A returned Promise cannot extend the boundary. |
| `SerialQueue` | Runs operations in order. `run(operation, signal)` returns `Promise<Awaited<T>>`; `settled()` joins only the operations submitted before it. The optional signal withdraws a waiting operation immediately. Once invoked, the operation owns its settlement. |
| `capturePlainRecord` | Capture the data fields of a plain record. Use `captureConfiguration` when the input is plugin configuration. |
| `recordFields<T>()(...keys)` | Build an exhaustive accepted-field set from a declaration type for `capturePlainRecord`. |
| `captureSynchronousDisposer(resource, missing)` | Captures the synchronous disposal method and its receiver on acquisition. The returned function takes no arguments. A missing method throws a TypeError with `missing`. The release method must return synchronously. |
| `assertSynchronous(value, message)` | Reject an asynchronous return through the same protocol while observing its outcome to prevent an unhandled rejection. Use at synchronous adapter boundaries; it cannot revoke work already started. |
| `walkDependencies(roots, dependencies, events)` | Walk dependencies depth-first in input order. Calls `enter(node, parent)` on first discovery and `leave(node)` after its dependencies. A back edge calls `cycle(path)` with the same node at both ends. Visitors complete synchronously. On failure, open iterators close from the deepest dependency to the root. |
| `captureDataArray(input, label)` | Read own array elements by index into a frozen copy. A hole throws a TypeError identifying its index. The caller validates element values. |
| `isTrimmedText(value)` | Accept a non-empty string without surrounding whitespace. Identities compare by exact string, so this one rule keeps look-alike identities out of every layer. |
| `capturePluginDeclaration(input)` | Capture and validate an immutable `AnyPlugin` from unknown input through the factory used by `definePlugin`; it runs neither setup nor schema and cannot recover erased configuration or Service types. |
| `onAbort(signal, callback)` | Calls back once with the original cancellation reason, immediately for an already aborted signal. Cancellation reaches the callback even if another listener stops event propagation. The returned function detaches the observation. |
| `freezeAbortReason(error?)` | Freezes a fresh Error for a cancellation signal and clears its constructor stack. The signal can retain the same reason and its explicit fields after the issuing owner is released. Omitting the argument creates a new `AbortError` DOMException. Forward a caller's existing reason by identity. |
| `waitForResult(signal, start)` | Calls `start(operationSignal)` synchronously while the parent is active. Each operation receives a fresh signal. Cancellation during the wait aborts it with an `AbortError` and rejects the caller’s Promise with the original parent reason. Late rejections are observed and the operation owns its resource cleanup. Completion detaches the parent signal before resolving or rejecting the wait. |

`recordFields` requires every field at compile time, including optional fields and fields from each union member, and rejects extra fields. Each tuple element must name one definite field; a union-valued element cannot stand in for an exhaustive enumeration. Widened arrays, numeric or symbol keys, and open index signatures cannot prove completeness. The set declares which fields may occur; the input boundary still owns required-field and value validation.

## Declaration descriptions and executable plans

`describePlugin(plugin, { jsonSchemaTarget })` projects a `PluginDescriptor` from the same Plugin declaration for documentation, UI and agent callers. It runs neither setup nor validate and does not guess erased TypeScript interfaces. `PluginConfigurationDescriptor.status` distinguishes `schemaAbsent` (no runtime configuration schema declared), `unavailable` (a validator without a JSON Schema exporter) and `available` (a standard JSON Schema exporter). The default target is `draft-2020-12`. `schemaAbsent` leaves the configuration shape and requiredness unknown: for example, `definePlugin<{ port: number }>(...)` can omit a schema while still requiring configuration at installation. Machine-readable input and output descriptions come from that same declaration through Standard Schema 1.1's Standard JSON Schema protocol, without a separate requiredness flag. The Plugin captures its validation and export methods at declaration and invokes them with their original receivers.

`PluginDescriptor.requires` preserves the relationship between requirement kind and optionality: a Service can be optional or required, while an ExtensionPoint always has `optional: false`. The public type retains that guarantee when callers narrow by `kind`.

A Plan exposes `plan.revisionSignal` for work that depends on its base revision. The signal aborts with `PLAN_STALE` on the first superseding commit or `HOST_QUARANTINED` on quarantine. Consuming an empty Plan leaves its revision current. Pass the caller’s cancellation signal to `host.apply`.

`PlanReport.bindings.before/after` show binding differences. `stopOrder` describes shutdown order. `candidates.action` is `declare` for declaration changes or `prepare` for instance preparation. `candidates.installations` lists installation IDs and origins in the corresponding order. Every prepared candidate publishes atomically, so there is no separate publication order. Installation `PlanOperation` entries carry before/after `DeclarationSnapshot` data with the frozen `PluginContractDescriptor` in `plugin` and its public `origin`. Host installation snapshots share this descriptor. Read `plugin.name`, `plugin.requires` and `plugin.provides` for the name and aliased contracts. These reads never invoke configuration schema exporters. Group operations describe id and parentId. Each affected Installation occurs once in `PlanReport.impact`. Direct changes report `installed`, `updated`, or `removed`. Indirect restarts report `providerChanged`; their `services` list identifies each affected Service and its previous or candidate provider in declaration order.

`BindingReport.optional` also discriminates provider availability: `optional: false` guarantees a string `provider`; only `optional: true` permits `provider: undefined`. Graph construction rejects a missing required Service provider before producing a report. Host diagnostics and Plans share this binding type.

Empty Plans and Group-only Plans reuse the committed installation graph and its frozen binding list. A Group-only commit advances the Host revision and keeps the running Instances. Cancellation before commit preserves the revision and returns the caller's reason. Removing a Group with owned Installations recompiles dependencies for the resulting installation change.
