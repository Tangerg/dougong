# Core API

The guides explain how to use the API. This page says what each export is.

## Functions

| `dougong` | Purpose |
| --- | --- |
| `createHost(options?)` | Creates a stopped `Host` |
| `definePlugin(plugin)` | Returns the declaration unchanged and helps to infer its types |
| `capturePlugin(value)` | Checks a plugin declaration obtained at run time and returns a frozen copy. Throws `PLUGIN_INVALID` if the value is not one |
| `install(id, declaration)`, `replace(id, declaration)`, `configure(id, configuration)`, `remove(id)` | Describe one `Edit` of a [change](../guide/transactions.md) |
| `observe(lifetime, source, observer)` | [Follows a value](../guide/lifetime.md#observe) with resources |
| `waitForResult(signal, start)` | Waits for the result of `start(signal)` until the signal aborts |
| `isCancellationReason(signal, error)` | Tells whether an error comes from this abort |

| `dougong/contracts` | Result |
| --- | --- |
| `service<T>(id)` | `Service<T>` |
| `optional(service)` | `OptionalService<T>` |
| `extensionPoint<T>(id)` | `ExtensionPoint<T>` |
| `event<T>(id)` | `Event<T>` |

`Requirement` and `Provision` are the Contracts that `requires` and `provides` accept. `ContractValue<C>` is the value type of a Contract.

## Host

| `HostOptions` | Meaning |
| --- | --- |
| `name` | Appears in diagnostics and in the `metadata` of plugins. `"host"` by default |
| `log(record)` | Receives what plugins log. A `HostLogRecord` contains `level`, `message`, `details` and `instance` |
| `onError(failure)` | Receives every `Failure` that no caller is waiting for |

| `Host` | Purpose |
| --- | --- |
| `plan(edits, signal?)` | Checks a list of edits and returns a `Plan` |
| `apply(plan, signal?)` | Carries out a `Plan` |
| `start(signal?)`, `stop()` | Start and stop all plugins. They do nothing if the Host is already in that state |
| `use(service, callback)` | Borrows a Service during the callback and returns its result |
| `contributions(point)` | Returns the `ContributionView` of an extension point, always the same one for the same Contract object |
| `diagnostics` | `Readable<HostSnapshot>` |
| `inspect()` | Lists the Instances that still hold something |

An `Edit` holds what was declared at the time, and only the functions above make one. Its configuration is read with `copyConfiguration()`, which returns a new copy every time.

A `Plan` contains its `revision`, the `changes` and the `bindings`. Each `PlannedChange` has an `installation` and a `kind`. Its `previousOrigin` and `origin` say where the plugin comes from before and after. They are `undefined` when it is not installed or was declared without an origin. A restart also has `causes`, and each `RestartCause` consists of a `contract`, the `previousProvider` and the `provider`. An optional Service can be without one.

## Diagnostics

| `HostSnapshot` | Meaning |
| --- | --- |
| `name` | The name of the Host |
| `status` | `stopped`, `starting`, `running`, `changing`, `stopping` or `quarantined` |
| `revision` | The number of commits |
| `installations` | Each `InstallationSnapshot` contains `id`, `pluginName`, `origin`, `status` and the `generation` that is running |
| `bindings` | Each `Binding` tells which `provider` an `installation` gets a `contract` from. An optional Service can be without one |
| `failures` | What went wrong in the last command |

`inspect()` returns `InstanceSnapshot` objects with `installation`, `generation` and `lifetime`. A `LifetimeSnapshot` contains:

| Field | Meaning |
| --- | --- |
| `label` | Its name |
| `phase` | A `LifetimePhase`: `active`, `disposing`, `disposed`, or `quarantined` if it could not release everything |
| `work` | The amount of unfinished work |
| `cleanups` | The number of cleanup functions that have not finished |
| `error` | Why a cleanup failed |
| `children` | The child Lifetimes that have not ended |

A Lifetime that is `disposing` waits for its `children`, then for its `work`, and then for one cleanup function after the other. Without children and work, the one that was registered as number `cleanups` is running.

## Plugins

| `PluginContext` | Content |
| --- | --- |
| `dependencies` | The Services and extension point views listed in `requires` |
| `lifetime` | `LifetimeContext`: `signal`, `defer`, `track`, `spawn` and `child`. The `ChildLifetime` that `child` returns also has `dispose()` |
| `events` | `EventOperations`: `on(event, listener, lifetime?)` and `emit(event, payload)` |
| `contributions` | `ContributionOperations`: `add(point, key, value, lifetime?)` returns a `Contribution` with `update` and `remove` |
| `logger` | `Logger`: `debug`, `info`, `warn` and `error` |
| `metadata` | `InstanceMetadata`: `hostName`, `installationId`, `pluginName` and `generation` |

A `ContributionView<T>` is a `Readable` array of `ContributionEntry<T>` with `use(entry, callback)`. Each entry contains `installation`, `key` and `value`.

These types help to write generic code:

| Type | Meaning |
| --- | --- |
| `Plugin`, `AnyPlugin` | A declaration with all its types, and the declaration of any plugin |
| `InstallationDeclaration` | What `install` and `replace` accept |
| `ConfigurationInput` | The configuration that a plugin accepts |
| `PlainData` | What an `origin` can contain: primitives, and arrays and plain objects of them |
| `Requirements`, `Provisions` | `requires` and `provides` |
| `ResolvedRequirement`, `ResolvedRequirements` | The dependencies that `setup` receives |
| `ProvidedServices` | What `setup` has to return |
| `CallbackResult` | What `use` and `track` return: the result of the callback, or a Promise of it if it can be awaited |
| `EventArguments`, `Cleanup` | The payload argument of an event, and a cleanup function |
| `Readable` | The same type as in `@dougongjs/reactive` |

## Errors {#errors}

Errors that an application can handle are of the class `DougongError`. Their [`code`](./errors.md) tells them apart, and `cause` is the original error. The type of `details` is `ErrorDetails`:

| Field | Meaning |
| --- | --- |
| `installations` | The Installations that the error is about |
| `contract` | The id of the Contract that the error is about |
| `failures` | Each `Failure` in a command, with `installation` and `error` |
| `issues` | The problems reported by the schema of a configuration |
