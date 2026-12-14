# Core API reference

The main `dougong` package is the actual kernel. This page records its public protocols; the guides show how to use them, and [Architecture and design rationale](./architecture.md) explains the boundaries.

## Public exports

| Responsibility | Exports |
| --- | --- |
| Contracts | `service`, `extensionPoint`, `event`, `optional`, `ContractKind`, `ContractValue`, `Service`, `ExtensionPoint`, `Event`, `OptionalService`, `Requirement` |
| Plugins | `definePlugin`, `describePlugin`, `PluginDescriptor`, `PluginConfigurationDescriptor`, `PluginContractDescriptor`, `PluginDescriptionOptions`, `Plugin`, `PluginAuthoring`, `AnyPlugin`, `PluginContext`, `Requirements`, `Provisions`, `ResolvedRequirement`, `ResolvedRequirements`, `ProvidedServices`, `InstanceMetadata` |
| Installation and planning | `ChangeSet`, `Group`, `Installation`, `InstallationDeclaration`, `InstallationOrigin`, `Plan`, `PlanReport`, `BindingReport`, `InstallationImpact`, `PlanOperation`, `DeclarationSnapshot`, `captureConfiguration`, `ConfigurationValue`, `ReadonlyConfiguration` |
| Execution | `createHost`, `Host`, `HostOptions`, `HostLogRecord`, `ApplyResult`, `HostStatus`, `InstallationState` |
| Resources | `LifetimeContext`, `ChildLifetime`, `Task`, `Cleanup`, `BackgroundTask`, `LifetimePhase`, `LifetimeSnapshot`, `UnresolvedObligation`, `Resource`, `Awaitable`, `disposeSymbol`, `asyncDisposeSymbol` |
| Events and contributions | `Contribution`, `ContributionEntry`, `ContributionLease`, `ContributionView`, `retainContributions`, `RetainedContributions`, `RetainedContribution`, `ContributionOperations`, `EventListener`, `EventArguments`, `EventOperations` |
| Observation and errors | `HostSnapshot`, `InstallationSnapshot`, `GroupSnapshot`, `SnapshotView`, `Logger`, `DougongError`, `ConfigurationValidationError`, `RecordedFailure`, `isError`, `isCancellationReason`, `isRestoredCancellation`, `ErrorSnapshot`, `ErrorDetails` |

## Contracts

A contract's identity is its token's `kind` and `id`, not the token object, so a token created in another realm or module copy can declare, provide and borrow the same contract. Services, Events and ExtensionPoints are separate namespaces and may share an `id`.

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
| `onError(error)` | Receives asynchronous error reports; if it fails, `log` receives the original error and the reporting failure together |
| `shutdownTimeoutMilliseconds`, `restorationTimeoutMilliseconds` | Waiting budgets; see [Execution and results](../guide/transactions.md#execution) |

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

`installation(id)` and `group(id)` query committed declarations only. An Installation exposes read-only `id`, `groupId`, `status` and `origin`; a Group exposes `id` and `parentId`. An Installation's `status` and `origin` change only with `host.stateRevision` or `host.status`.

`host.use(token, callback)` borrows the committed Service and returns `Promise<Awaited<Result>>`; an optional Service passes `undefined` when it has no provider. `host.contributions(point)` returns a contribution view. `apply`, `start` and `stop` resolve with an immutable `ApplyResult` (`stateRevision` and `affectedInstallations`) and reject on failure. The standard `[Symbol.asyncDispose]` calls `stop`.

A Host is `stopped`, `starting`, `running`, `changing`, `stopping` or `quarantined`. `quarantined` is terminal; see [Application handling after quarantine](../guide/transactions.md#quarantine).

## Plans and reports {#plan-report}

`PlanReport` is serializable and contains no modules, functions, configuration payloads or runtime objects:

| Field | Content |
| --- | --- |
| `operations` | Each `PlanOperation`; installation operations carry before and after `DeclarationSnapshot` values, with `configure` and `replace` reported separately |
| `bindings.before/after` | The binding difference, as `BindingReport` items |
| `impact` | One `InstallationImpact` per affected installation: `installed`, `updated`, `removed`, or an indirect `providerChanged` restart with its `services` |
| `candidates` | `action` is `prepare` (running Host, listed by dependency layer) or `declare` (stopped Host, listed in operation order), with installation IDs and origins |
| `stopOrder` | The stop order of existing installations |

`DeclarationSnapshot.plugin` is a frozen `PluginContractDescriptor` (`name`, `requires`, `provides`), shared with Host snapshots. In a `BindingReport`, `optional: false` guarantees a string `provider`; only an optional requirement can lack one.

`plan.revisionSignal` aborts with `PLAN_STALE` at the next commit and with `HOST_QUARANTINED` on quarantine, so work that depends on the baseline can observe it. A Plan that changes only Groups reuses the committed installation graph and advances the revision without restarting Instances.

## Contributions and events

`ContributionView<T>`:

- `get()` returns a frozen array of `ContributionEntry` values in publication order, each naming the contributing `installation` and its `key`. Entries are data; a copy identifies the same contribution.
- `use(entry, callback)` borrows the contribution's owner and returns `Promise<Awaited<Result>>`.
- `retain(entry)` returns a frozen `ContributionLease` with `value` and `[Symbol.dispose]` for holding a value across synchronous renders, or `undefined` when the entry is unpublished, withdrawn or its provider is sealed. Like `use`, a lease keeps the owner busy, so a reader returns it once the entry leaves the snapshot. Reading `value` after release throws `LIFETIME_DISPOSED`.
- `subscribe(listener)` follows the Host snapshot protocol.

During a Host transition, an unaffected owner's contribution update is published with the next contribution snapshot; until then `use` and `retain` read the last published value.

`retainContributions(view, select, onChange)` shares one set of leases among rendering readers. `select` receives a frozen array of `RetainedContribution` records (`installation`, `key`, `value`) and returns the records to keep in display order; `RetainedContributions.get()` returns them and keeps the same array until the source publishes. `onChange` runs synchronously after the previous leases are returned. Disposing the handle returns every lease; multiple release failures form an `AggregateError`. To switch sources, dispose the old handle first.

`ContributionOperations.add(point, key, value, lifetime?)` registers a contribution and `EventOperations.on(event, listener, lifetime?)` registers a listener. `emit` waits for every listener and aggregates their failures; see [Writing plugins](../guide/writing-plugins.md). `EventListener` and `EventArguments` describe listener signatures.

## Diagnostics and observation

`host.diagnostics` is a `SnapshotView<HostSnapshot>`: `get()` reads a stable snapshot and `subscribe()` receives payload-free invalidations without replay, returning a standard Disposable. Unchanged parts keep their object identity. Besides status and revision, a `HostSnapshot` contains `installations` (`InstallationSnapshot`), `groups` (`GroupSnapshot`), `bindings`, `unresolved` and `error`. Lifetimes appear as plain `LifetimeSnapshot` data.

Subscription callbacks must complete synchronously; public types reject callbacks that return a Promise or thenable, and the runtime checks the same rule. Subscriber failures go to the publisher's error reporter. If the reporter also fails, both errors form an `AggregateError` reported as uncaught in a separate microtask, leaving any settled business result untouched.

Plugins write through the four synchronous methods of `context.logger` (`Logger`); the Host delivers them to `HostOptions.log`.

## Errors and cancellation {#errors}

[Error codes](./errors.md) covers `DougongError` and its codes. `ErrorDetails` reports the outcome, phase and stateRevision, plus optional installations, contracts, dependency path and impact. `isError(value)` recognizes native Errors, including those from other realms.

`isCancellationReason(signal, error)` tests whether that signal cancelled the error, following [Cancellation reasons](../guide/lifetime.md#cancellation). `isRestoredCancellation(signal, error)` tests whether a transaction cancelled by that signal restored its previous state; see [Execution and results](../guide/transactions.md#execution).

## Advanced composition primitives

`dougong/advanced` serves adapters and domain extensions without exposing the Engine or mutable registries.

| Primitive | Responsibility |
| --- | --- |
| `SnapshotPublisher` | A lazy snapshot publisher. The reader receives the last successful snapshot; after invalidation the next `get()` reads once |
| `batchSnapshotNotifications` | Merges publications in one synchronous callback and delivers them when it returns |
| `SerialQueue` | Runs operations in order. `run(operation, signal)` returns `Promise<Awaited<T>>` and the signal withdraws a still-queued operation; `settled()` waits for earlier operations |
| `capturePlainRecord` | Captures a plain record's own data fields |
| `recordFields<T>()(...keys)` | Builds an exhaustive field set from a declared type for `capturePlainRecord`; missing or extra fields fail to compile |
| `captureSynchronousDisposer(resource, missing)` | Saves a resource's synchronous disposal method on acquisition and returns a parameterless release |
| `assertSynchronous(value, message)` | Rejects an asynchronous result and observes it to avoid unhandled rejections |
| `walkDependencies(roots, dependencies, events)` | Depth-first traversal calling `enter` and `leave`, and `cycle(path)` on a back edge |
| `captureDataArray(input, label)` | Freezes a shallow copy of a dense array; a hole throws a TypeError naming its index |
| `isTrimmedText(value)` | A non-empty string without surrounding whitespace, the identity text rule shared by every layer |
| `capturePluginDeclaration(input)` | Captures and validates an `AnyPlugin` from unknown input without running setup or schemas |
| `onAbort(signal, callback)` | Calls back synchronously once with the original reason, immediately if already aborted; returns a detach function |
| `freezeAbortReason(error?)` | Freezes a newly created abort reason and clears its stack; creates an `AbortError` when omitted |
| `waitForResult(signal, start)` | Runs `start` with an independent operation signal; rejects with the parent's reason on abort while the operation keeps its cleanup |

## Declaration descriptions

`describePlugin(plugin, { jsonSchemaTarget })` projects a `PluginDescriptor` from the same declaration for documentation, UIs and agents without running setup or validators. `PluginConfigurationDescriptor.status` is `schemaAbsent`, `unavailable` (a validator without a JSON Schema export) or `available` (a Standard JSON Schema export); the default target is `draft-2020-12`. `schemaAbsent` does not say whether configuration is required. `PluginDescriptor.requires` distinguishes Services from ExtensionPoints, and only a Service can be `optional`.
