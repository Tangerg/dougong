# Upgrading

Upgrade all Dougong packages of an application to the same version, and then run its type checks and tests.

## From 0.25

| Before | Now |
| --- | --- |
| What a listener writes to a signal takes effect at once | It takes effect after all listeners of this round have run, see [writing in a listener](./reactive.md#writing) |
| If the callback of `use` returns something else than a Promise that can be awaited, `use` returns it unchanged | It returns a Promise of it, and the loan lasts until that settles |
| Declarations and manifests follow later changes of the objects they came from | They are recorded in `install`, `replace` and `select` |
| `platform` of an `ArtifactOrigin` | Removed. The id of an Installation begins with the `id` of its Platform |

## From 0.24 and earlier

0.25 has a new public API. The functions in `dougong/contracts` have not changed.

### Changes

| Before | Now |
| --- | --- |
| `const change = host.change()`, `change.install(id, …)`, `host.plan(change)` | `host.plan([install(id, …)])` |
| `change.replace`, `configure` and `remove` with an Installation handle | `replace`, `configure` and `remove` with an id |
| `host.installation(id)` | A row of `host.diagnostics.get().installations` |
| `plan.report` | `plan.changes` and `plan.bindings` |
| `apply` returns an `ApplyResult` | It returns nothing. Read `host.diagnostics` |
| `change.group`, `host.group` | Create edits for a group of ids, as in [example 06](https://github.com/Tangerg/dougong/blob/main/examples/src/06-workspaces.ts) |
| `definePlugin` returns a new object of type `PluginAuthoring` | It returns the declaration unchanged, of type `Plugin` |
| `captureConfiguration`, `describePlugin` | Removed. A configuration is data that `structuredClone` can copy, and a declaration is an ordinary object |

### Services and contributions

| Before | Now |
| --- | --- |
| `host.useSync(service, callback)` | `host.use(service, callback)`. A synchronous callback returns synchronously |
| `view.retain(entry)`, `retainContributions` | Read `entry.value` directly, and call functions in it through `view.use` |
| `host.instances` | `host.inspect()` |
| `host.status`, `host.stateRevision` | `status` and `revision` of `host.diagnostics.get()` |
| `SnapshotView` | `Readable` |

### Resources and cancellation

The public API no longer uses `Symbol.dispose` and `Symbol.asyncDispose`, and therefore runs in WebKit as it is.

| Before | Now |
| --- | --- |
| `subscribe`, `events.on`, `spawn` and `observe` return a Disposable | They return the function that ends it |
| `contribution[Symbol.dispose]()` | `contribution.remove()` |
| `child[Symbol.asyncDispose]()` | `child.dispose()` |
| `host[Symbol.asyncDispose]()` | `host.stop()` |
| `lifetime.use(resource)` | `lifetime.defer(() => resource.close())` |
| `await lifetime.acquire(open)` | `const resource = await open(lifetime.signal)`, followed by `defer` |
| `lifetime.run(task)` | `lifetime.track(task)` |
| `lifetime.interrupt(callback)` | `lifetime.signal.addEventListener("abort", callback)` |
| `CancellationSignal`, `createCancellation()` | `AbortSignal`, `new AbortController()` |
| `isRestoredCancellation` | `isCancellationReason`. A cancelled command rejects with the reason of the abort |
| `shutdownDeadline`, `restorationDeadline` | The application [limits the waiting](./transactions.md#stop) with `waitForResult` |

### Errors

- `details.failures` lists every failure in a command, and `cause` is the original error. `details.outcome`, `details.phase` and `RecordedFailure` are gone.
- `EVENT_BEFORE_COMMIT` is now `INSTANCE_NOT_RUNNING`.
- `PLAN_FOREIGN` and `PLAN_CONSUMED` are now `PLAN_STALE`. A command that fails does not consume its plan.
- `INSTALLATION_UNCOMMITTED` is now `INSTALLATION_MISSING`.
- `ConfigurationValidationError` is now `details.issues` of `CONFIGURATION_INVALID`.

### Reactive

| Before | Now |
| --- | --- |
| Reads in `batch` return the value from before the writes | Writes take effect at once. Only notifications wait for the end of `batch` |
| An error in a listener is thrown to the writer | It becomes an unhandled Promise rejection |
| The type `Signal` | `Readable` |
| `observe` from `@dougongjs/reactive` | `observe` from `dougong`, with a Lifetime as its first argument |
| `bridge(owner, source)` | `const [value, close] = bridge(source)` |

### Platform

| Before | Now |
| --- | --- |
| `platform.select([platform.catalog.add(input)])` | `platform.select(input)` |
| `platform.registrations()`, `registration.snapshot` | `platform.diagnostics` |
| `platform.activate("startup")` | `platform.deliver({ event: "startup" })` |
| `platform.activate([registration], { remove })` | `platform.deliver({ install: [name], remove: [name] })` |
| `memoryLoader(entries)` | `(reference) => modules[reference]` |
| `allowPermissions(["files:read"])` | `allowPermissions("files:read")` |
| The `configuration` of an Artifact | The `configure` option of `createPlatform` |
| `platform[Symbol.asyncDispose]()` | Not needed. Uninstall with `deliver({ remove })` |
| `PlatformError`, `PermissionDeniedError` | [Codes](../reference/errors.md#platform) of `DougongError` |

### dougong/advanced

This entry point is gone. Import `waitForResult` from `dougong`. Use `signal` and `batch` in place of `SnapshotPublisher` and `batchSnapshotNotifications`. Applications implement the other tools themselves.

## Earlier versions

Earlier documentation is kept with the source of each tag, for example [the documentation of 0.24.1](https://github.com/Tangerg/dougong/tree/v0.24.1/docs/en).
