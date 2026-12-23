# Core API reference

Use `dougong/contracts` for contracts, `dougong` for plugin composition and execution, and `dougong/advanced` for adapter tools. See [Architecture and design rationale](./architecture.md).

## Public exports

Import the contracts from the subpath indicated in the table. All other rows use `dougong`.

| Responsibility | Exports |
| --- | --- |
| `dougong/contracts` | `service`, `extensionPoint`, `event`, `optional`, `ContractKind`, `ContractValue`, `Service`, `ExtensionPoint`, `Event`, `OptionalService`, `Requirement` |
| Plugins | `definePlugin`, `describePlugin`, `PluginDescriptor`, `PluginConfigurationDescriptor`, `PluginContractDescriptor`, `PluginDescriptionOptions`, `Plugin`, `PluginAuthoring`, `AnyPlugin`, `PluginContext`, `Requirements`, `Provisions`, `ResolvedRequirement`, `ResolvedRequirements`, `ProvidedServices`, `InstanceMetadata` |
| Installation and planning | `ChangeSet`, `Group`, `Installation`, `InstallationDeclaration`, `InstallationOrigin`, `Plan`, `PlanReport`, `BindingReport`, `InstallationImpact`, `PlanOperation`, `DeclarationSnapshot`, `captureConfiguration`, `ConfigurationValue`, `ReadonlyConfiguration` |
| Execution | `createHost`, `Host`, `HostOptions`, `HostLogRecord`, `ApplyResult`, `HostStatus`, `InstallationState` |
| Resources | `LifetimeContext`, `ChildLifetime`, `Task`, `Cleanup`, `BackgroundTask`, `LifetimePhase`, `LifetimeSnapshot`, `UnresolvedObligation`, `Resource`, `Awaitable` |
| Events and contributions | `Contribution`, `ContributionEntry`, `ContributionLease`, `ContributionView`, `retainContributions`, `RetainedContributions`, `RetainedContribution`, `ContributionOperations`, `EventListener`, `EventArguments`, `EventOperations` |
| Observation and errors | `HostSnapshot`, `InstallationSnapshot`, `GroupSnapshot`, `InstanceSnapshot`, `SnapshotView`, `Logger`, `DougongError`, `ConfigurationValidationError`, `RecordedFailure`, `isCancellationReason`, `isRestoredCancellation`, `ErrorSnapshot`, `ErrorDetails` |

## Contracts

Standalone declarations can import `dougong/contracts` in a plain ES2022 environment without initializing execution. See [runtime requirements](../guide/getting-started.md#runtime-requirements).

Contract identity follows the token's `kind` and `id`. Tokens from other realms or module copies can declare, provide and borrow the same contract. Services, Events and ExtensionPoints have separate namespaces and may share an `id`.

`optional(service)` returns a frozen requirement with `kind: "optional"` and the Service’s `id`. It resolves in the same Service namespace. Only the requirement allows a missing provider.

## Plugin types

`definePlugin` returns `Plugin<Configuration, Requires, Provides, ConfigurationInput>`. [Writing plugins](../guide/writing-plugins.md) covers the authoring rules.

- Annotate a declaration passed to `definePlugin` with `PluginAuthoring<...>`.
- `AnyPlugin` is the type-erased declaration boundary. A loader captures one from unknown input with `capturePluginDeclaration` from `dougong/advanced` instead of asserting a module to a concrete `Plugin<...>`.
- A context adapter can `Pick` `name`, `requires` and `provides` from `PluginAuthoring`, take the `setup` result with `ReturnType`, and keep their `NoInfer` markers. It passes the composed declaration to `capturePluginDeclaration`.
- Without a schema, `ConfigurationInput` must be assignable to `Configuration`. With a Standard Schema, installation accepts its input and `setup` receives a deeply read-only `ReadonlyConfiguration<T>` view of its output. `captureConfiguration(value)` captures and freezes data in the [configuration value domain](../guide/writing-plugins.md#configuration).

## Host and changes

`createHost(options?)` creates an empty Host in `stopped` state at revision zero. `HostOptions`:

| Option | Meaning |
| --- | --- |
| `name` | A non-empty Host name without surrounding whitespace |
| `log(record)` | Receives a `HostLogRecord`: level, message and business arguments, plus `instance` for plugin logs |
| `onError(error)` | Receives errors that cannot be returned to a caller; if it fails, `log` receives the original error and the reporting failure together |
| `shutdownDeadline`, `restorationDeadline` | Independent `ScheduleDeadline` callbacks. See [Execution and results](../guide/transactions.md#execution) |

`host.reportError` is an error reporter that can be passed directly. Operations on a Host, a ChangeSet and the plugin context are standalone functions that may be destructured or passed separately.

A `ChangeSet` only records intent:

| Method | Behavior |
| --- | --- |
| `install(id, { plugin, configuration?, origin? }, group?)` | Creates an Installation with a fixed ID and Group |
| `configure(installation, input)` | Replaces only the configuration, keeping the Plugin and origin |
| `replace(installation, { plugin, configuration?, origin? })` | Replaces the declaration, keeping identity and Group; omitting `origin` clears it |
| `remove(installation)` | Removes the Installation |
| `group(id, parent?)`, `removeGroup(group)` | Declares or removes a Group subtree |

`InstallationDeclaration<P>` pairs a plugin with its configuration. A schema that requires input requires `configuration`; an omitted optional configuration reaches the schema as `undefined`. To choose between plugins, put each plugin and its configuration in one declaration so TypeScript checks every branch:

```ts
const declaration: InstallationDeclaration<typeof textPlugin | typeof numberPlugin> = useText
  ? { plugin: textPlugin, configuration: "text" }
  : { plugin: numberPlugin, configuration: 42 };
const installation = change.install("selected", declaration);
```

For an `Installation<First | Second>`, `configure` requires input accepted by both Plugins. Generic code can forward an `InstallationDeclaration<P>` and receive an `Installation<P>`.

```ts
const change = host.change();
const group = change.group("workspace");
const installation = change.install("search", { plugin, configuration }, group);
await host.apply(await host.plan(change));
await host.start();

const next = host.change();
next.configure(installation, nextConfiguration);
await host.apply(await host.plan(next));

const remove = host.change();
remove.removeGroup(group);
await host.apply(await host.plan(remove));
await host.stop();
```

`installation(id)` and `group(id)` query committed declarations only. A Group exposes `id` and `parentId`. An Installation is a frozen identity handle. Spreading it with `{ ...installation }` or serializing it to JSON reads only the identity fields `id` and `groupId`.

`installation.status` and `installation.origin` are live read-only properties. To save a point-in-time value, read those properties explicitly or use a committed snapshot from `host.diagnostics.get().installations`. Failed planning or cancelled execution can move an uncommitted handle from `pending` to `removed` while the Host revision stays the same.

`host.use(token, callback)` borrows a committed Service and returns `Promise<Awaited<Result>>`. `host.useSync(token, callback)` returns a value or throws synchronously. Both pass `undefined` for an absent optional Service. A Promise or thenable returned from a `useSync` callback causes an immediate `TypeError`. A borrowed provider stays busy until that result settles. The Host reports a later rejection to its error handler.

`host.contributions(point)` returns a contribution view. `apply`, `start` and `stop` resolve with an immutable `ApplyResult` (`stateRevision` and `affectedInstallations`) and reject on failure. The standard `[Symbol.asyncDispose]` calls `stop`.

A Host is `stopped`, `starting`, `running`, `changing`, `stopping` or `quarantined`. `quarantined` is terminal; see [Application handling after quarantine](../guide/transactions.md#quarantine).

## Plans and reports {#plan-report}

`PlanReport` is serializable and contains no modules, functions, configuration payloads or runtime objects:

| Field | Content |
| --- | --- |
| `operations` | Each `PlanOperation`; installation operations carry before and after `DeclarationSnapshot` values, with `configure` and `replace` reported separately |
| `bindings.before/after` | The complete ordered `BindingReport` lists before and after the change |
| `impact` | One `InstallationImpact` per affected installation: `installed`, `updated`, `removed`, or an indirect `providerChanged` restart with its `services` |
| `candidates` | `action` is `prepare` (running Host, listed in setup order) or `declare` (stopped Host, listed in operation order), with installation IDs and origins |
| `stopOrder` | The stop order of existing installations |

`DeclarationSnapshot.plugin` is a frozen `PluginContractDescriptor` (`name`, `requires`, `provides`), shared with Host snapshots. In a `BindingReport`, `optional: false` guarantees a string `provider`; only an optional requirement can lack one.

Each list follows setup order: providers precede their consumers and declaration order decides the rest. Rows of one Installation follow its Service requirements. A binding on the same Installation keeps its identity while its Service ID, optionality and provider stay the same, even if the row moves. An unchanged sequence reuses the whole list. After commit, `host.diagnostics.get().bindings` is the Plan’s `bindings.after`.

`plan.revisionSignal` aborts with `PLAN_STALE` at the next commit and with `HOST_QUARANTINED` on quarantine, so work that depends on the baseline can observe it. A Plan that changes only Groups reuses the committed installation graph and advances the revision without restarting Instances.

## Contributions and events

Keep the view returned by `host.contributions(point)` for repeated reads. It follows the same Contract ID across withdrawals, stops and restarts. Compare the snapshots and entries returned by `get()` for changes. Separate calls can return different view handles. A plugin's dependency view closes with its Lifetime. Only a subscription adds a cleanup to that Lifetime.

`ContributionView<T>`:

- `get()` returns a frozen array of `ContributionEntry` values in publication order, each naming the contributing `installation` and its `key`. The entry reference stays stable for one publication, including across updates to other entries. A published update, re-registration or rebuilt instance creates a new entry. Updating directly with an `Object.is`-equal value does nothing. A copy can address the current value but loses publication identity.
- `use(entry, callback)` borrows the current published value until the callback result settles. It returns `Promise<Awaited<Result>>` and rejects with `CONTRIBUTION_UNAVAILABLE` when the contribution cannot be borrowed.
- On an active view, `retain(entry)` synchronously returns a frozen `ContributionLease`, or `undefined` for an unpublished or withdrawn entry or a sealed provider. `lease.entry` identifies the publication actually borrowed. `lease.value` holds the value from that publication. Returning it with `[Symbol.dispose]()` makes subsequent `value` reads throw `LIFETIME_DISPOSED`.
- `subscribe(listener)` follows the Host snapshot protocol.

During a Host transition, an unaffected owner's update becomes visible with the next contribution snapshot. Until then `use` and `retain` read the previous published value. A standalone `Contribution.update` leaves `host.stateRevision` unchanged. See [quarantine and view sealing](../guide/transactions.md#quarantine) for the distinct errors at each stage.

`retainContributions(view, select, onChange)` lets readers share a set of leases. Both callbacks are required and must finish synchronously. `select` receives a frozen array of `RetainedContribution` records (`entry`, `value`) and returns distinct offered records in the desired order. `RetainedContributions.get()` returns the same array until the next source notification.

The source's `get()` must synchronously return an array of entries and keep the same snapshot until it changes. The reader passes each snapshot entry directly to the source's `retain`, so a source can index values by publication identity. Each lease must expose the exact entry object for the publication it borrowed. If a borrow picks up another publication or the snapshot changes during selection, the reader releases its leases and throws `CONTRIBUTION_UNAVAILABLE`, even when notification delivery is batched.

Custom sources follow the same synchronous contract. If either the initial read or the final check returns a Promise in place of a snapshot, the reader returns any leases and throws `TypeError`. The reader also checks `onChange` and throws synchronously during notification if it returns an asynchronous result, even when the source ignores its subscriber's return value.

Rejected rows expire after selection. A source notification or reader disposal revokes all previous rows, including those being read by `select`, before returning the first lease. The `entry`, including `entry.installation` and `entry.key`, remains readable. Reading `value` on an expired row throws `LIFETIME_DISPOSED`. Selection failure also returns all leases. Multiple release errors form an `AggregateError`. On a source notification, `onChange` runs synchronously after successful release. Dispose the old handle before switching sources.

`ContributionOperations.add(point, key, value, lifetime?)` registers a contribution and `EventOperations.on(event, listener, lifetime?)` registers a listener. `emit` waits for every listener and aggregates their failures; see [Writing plugins](../guide/writing-plugins.md). `EventListener` and `EventArguments` describe listener signatures.

## Diagnostics and observation

A Host has two `SnapshotView`s. `get()` reads a stable snapshot and `subscribe()` receives payload-free invalidations without replay, returning a standard Disposable. Unchanged parts keep their object identity.

| View | Snapshot | When it changes |
| --- | --- | --- |
| `host.diagnostics` | `HostSnapshot`: name, status, revision, `installations` (`InstallationSnapshot`), `groups` (`GroupSnapshot`), `bindings` and `error` | A commit, a status transition, or another failure recorded after quarantine |
| `host.instances` | A list of `InstanceSnapshot`: the installation ID, generation and `LifetimeSnapshot` of every Instance the Host still owns | A task, borrow, child Lifetime or other resource is registered or released |

`host.instances` follows creation order and includes generations that are preparing or shutting down. An Instance leaves the list only after all its release obligations finish.

Subscription callbacks must complete synchronously; public types reject callbacks that return a Promise or thenable, and the runtime checks the same rule. Subscriber failures go to the publisher's error reporter. If the reporter also fails, both errors form an `AggregateError` reported through a separate rejected Promise, leaving any settled business result untouched.

Plugins write through the four synchronous methods of `context.logger` (`Logger`); the Host delivers them to `HostOptions.log`.

## Errors and cancellation {#errors}

Plugin logs have no output unless you supply a synchronous `log`. Route background failures to `onError` or `log`. If neither is configured or both reporting paths fail, the runtime receives a separate unhandled Promise rejection. Depending on runtime policy this may terminate the process.

`createCancellation(...parents)` returns a frozen `CancellationSource`. Keep `abort(reason?)` with the owner and pass its read-only `signal` (`CancellationSignal`) to the operation. The first request wins, including a parent already cancelled at creation. An omitted or undefined reason creates a frozen `Error` named `AbortError`. Cancellation detaches all parents. Dispose the source to end propagation on normal completion without cancelling the work.

Use signals from the same Core for composition, Host commands, Lifetime tasks, `SerialQueue.run` and `waitForResult`. Native `AbortSignal` objects, proxies and signals from a second copy of Core are invalid. For these inputs `createCancellation`, `SerialQueue.run` and `waitForResult` throw a synchronous `TypeError`. The Host checks the signal synchronously before queuing a command. An invalid signal leaves the Plan available for another `apply`. Both `host.plan` and `lifetime.run` reject with `TypeError`. You can retry planning with the same ChangeSet after passing an invalid signal. Cancelling with a valid signal consumes the ChangeSet and retires its new installations, even if the signal was already aborted. The independent Reactive package needs only the read-only observation protocol.

Every linked signal receives the reason before the first listener runs. A listener that cancels another parent cannot replace that reason, even when several paths lead to the same signal.

`signal.aborted` and `signal.reason` reflect the same request. `signal.throwIfAborted()` throws that reason. `signal.onAbort(listener)` returns a `Disposable` and calls the listener synchronously once with the reason. Late registration runs immediately and propagates exceptions to the caller. During dispatch, one failing listener cannot block others or interrupt cleanup. Its failure surfaces as a separate rejected Promise. Listeners must finish synchronously. See [native I/O](../guide/lifetime.md#native-io).

[Error codes](./errors.md) covers `DougongError` and its codes. `ErrorDetails` reports the outcome, phase and stateRevision, plus optional installations, contracts, dependency path and impact. Use the standard `Error.isError(value)` to recognize native errors, including those from other realms. With TypeScript 5.9, add `ESNext.Error` to `lib` if you call that method directly.

`isCancellationReason(signal, error)` tests whether that signal cancelled the error, following [Cancellation reasons](../guide/lifetime.md#cancellation). `isRestoredCancellation(signal, error)` tests whether a transaction cancelled by that signal restored its previous state; see [Execution and results](../guide/transactions.md#execution).

## Advanced composition primitives

`dougong/advanced` serves adapters and domain extensions without exposing the Engine or mutable registries.

| Primitive | Responsibility |
| --- | --- |
| `SnapshotPublisher` | Reads on demand after invalidation. If invalidated during a read, it discards the obsolete value or error and reads again with the last published snapshot until the reader settles |
| `batchSnapshotNotifications` | Merges publications in one synchronous callback and delivers them when it returns |
| `SerialQueue` | Runs operations in order. `run(operation, signal)` returns `Promise<Awaited<T>>` and the signal withdraws a still-queued operation; `settled()` waits for earlier operations |
| `capturePlainRecord` | Captures a plain record's own data fields |
| `recordFields<T>()(...keys)` | Builds an exhaustive field set from a declared type for `capturePlainRecord`; missing or extra fields fail to compile |
| `captureSynchronousDisposer(handle, missing)` | Captures a registration's synchronous release method and returns a parameterless release. A Promise in place of a handle causes a synchronous error. If the registration later succeeds, its handle is released automatically |
| `assertSynchronous(value, message)` | Rejects an asynchronous result and observes it to avoid unhandled rejections |
| `synchronousValues(values, message)` | Returns an iterator over a synchronous iterable. It captures the original `next` method once and rejects asynchronous steps, including during early close. The yielded values can themselves be Promises. |
| `walkDependencies(roots, dependencies, events)` | Depth-first traversal of synchronous iterables. Calls `enter` and `leave`, and `cycle(path)` on a back edge. Each iterator retains its original `next` method. An asynchronous iterator step or non-object result throws `TypeError` before visiting a root or dependency. If a visitor fails, open iterators close from the inside out and the original failure wins |
| `captureDataArray(input, label)` | Freezes a shallow copy of a dense array; a hole throws a TypeError naming its index |
| `isTrimmedText(value)` | A non-empty string without surrounding whitespace, the identity text rule shared by every layer |
| `capturePluginDeclaration(input)` | Captures and validates an `AnyPlugin` from unknown input without running setup or schemas |
| `freezeAbortReason(error?)` | Freezes a new cancellation reason and clears its stack. With no argument, creates an `AbortError` typed as `Readonly<Error>`. An explicit `T extends Error` yields `Readonly<T>` |
| `waitForResult(signal, start)` | Runs `start` with an independent operation signal; rejects with the parent's reason on abort while the operation keeps its cleanup |

## Declaration descriptions

`describePlugin(plugin, { jsonSchemaTarget })` projects a `PluginDescriptor` from the same declaration for documentation, UIs and agents without running setup or validators. `PluginConfigurationDescriptor.status` is `schemaAbsent`, `unavailable` (a validator without a JSON Schema export) or `available` (a Standard JSON Schema export); the default target is `draft-2020-12`. `schemaAbsent` does not say whether configuration is required. `PluginDescriptor.requires` distinguishes Services from ExtensionPoints, and only a Service can be `optional`.
