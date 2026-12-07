# Migrating from 0.15.0 to 0.16.0

Upgrade the `dougong`, `@dougongjs/platform` and `@dougongjs/reactive` packages your application uses to 0.16.0 together. After applying the changes below, run your application's type checks and integration tests. [0.16.0 release notes](../reference/release-0.16.0.md)

## Create a Host and commit installations

Remove `createResourceAuthority`, `ResourceAuthority` and `HostOptions.resourceAuthority`. One copy of Core tracks ownership across all its Lifetimes. Only one Lifetime can own an external resource object at a time. Applications sharing resources across packages must share the same copy of Core.

Move `HostOptions.groups` and `installations` into the first change. Create parent Groups first and pass the Group handle to the installation. Planning validates configuration and dependencies. Calling `start()` runs the plugins.

```ts
const host = createHost();
const change = host.change();
const group = change.group("workspace");
const search = change.install("search", { plugin, configuration, origin }, group);
await host.apply(await host.plan(change));
await host.start();
```

- Installation and replacement both accept `InstallationDeclaration<P>`. Convert stored `InstallationArguments`, `InstallationOptions`, `InitialInstallation` or `InstallationUpdate` values into declarations or configuration inputs according to their purpose.
- Convert configuration-only `change.update` calls to `change.configure(search, input)`. Use `change.replace(search, { plugin, configuration, origin })` for a new plugin. Pass any origin or input you want to keep. Omitting optional input gives the new plugin `undefined` or its schema default.
- Pass `PluginAuthoring` declarations through `definePlugin` to capture their Standard Schema methods. To change the schema, declare the plugin again and replace it. Adapters can accept unknown modules or another Core copy's declarations with `capturePluginDeclaration` from `dougong/advanced`.
- Pass the issued ChangeSet, Plan, Installation, Group, Artifact and Registration handles back to commands. Serialize `plan.report` for inspection. TypeScript rejects spread copies of handles and reassignment of frozen operations. [Plans and execution](./transactions.md)

## Await results and release resources

`host.use`, `ContributionView.use`, `Task.result`, `lifetime.run` and `SerialQueue.run` resolve to the result directly. Remove `{ value }` destructuring. `lifetime.acquire` resolves to the adopted resource, so remove `{ resource }` as well. Drop imports of `ResolvedValue` and `resolveValue`.

```ts
const answer = await host.use(SEARCH, (search) => search.query(query));
const connection = await lifetime.acquire((signal) => openConnection(signal));
```

Call SDK-specific receipt methods inside the borrow callback. `lifetime.track(start)` returns the native Promise created by `start`. Wrap a custom thenable with `Promise.resolve` inside `start`. Use the global TypeScript `Disposable` and `AsyncDisposable` types from `ESNext.Disposable`. Keep using the packages' `disposeSymbol` and `asyncDisposeSymbol` at runtime.

## Manage contributions and observation

- Pass a child Lifetime directly as the last argument to `events.on` and `contributions.add`. Replace `{ lifetime: child }` with `child` and `LifetimeOwnership` with `LifetimeContext`. Closing a child withdraws its contributions and waits for existing borrows. Drop the old `LIFETIME_BUSY` branch. A Host change that would destroy a busy generation rejects with [`HOST_BUSY`](../reference/errors.md).
- `view.retain(id)` can return `undefined`. `retainContributions` skips entries that are unavailable. A custom source's `get()` must return an array with its own ID at every index. Subscriptions, leases and the reader's `onChange` callback must finish disposal or notification synchronously. Hand asynchronous work to `lifetime.spawn`.
- `bridge`, `observe` and contribution readers capture their source operations on connection. Dispose and reconnect to switch sources. Acquire a contribution view while the Host is healthy if it must survive quarantine. Later requests synchronously throw [`HOST_QUARANTINED`](../reference/errors.md). Existing views retain their final IDs. [Application code](./application-code.md)

## Load and activate external plugins

Replace the `loader` and `authorizer` objects with `load` and `authorize` functions. Replace `ImportLoader`, `MemoryLoader` and `PermissionSet` with `importPlugin`, `memoryLoader` and `allowPermissions`, respectively. ES modules still default-export their plugin and can use `load: importPlugin`. Store plugin declarations directly in an in-memory loader. Custom loaders return a declaration or a Promise for it. Bind methods that need their receiver. Move `PlatformOptions.logger` to the Host's `log` or `onError`. Custom Host adapters must expose `reportError`. Drop `isLogger` and `captureLogger` imports.

```ts
const platform = createPlatform({
  id, apiVersion, host,
  load: memoryLoader([[reference, plugin]]),
  authorize: allowPermissions(grants),
});
await platform.activate(event);
await platform.activate([], { remove: [obsolete] });
```

Replace `trigger(event)` with `activate(event)` and use `preview(event)` to inspect the delivery graph. The last line replaces `remove(...registrations)`. The preview drops its constant `deferred` field. Handle [`PLAN_STALE`](../reference/errors.md) or [`HOST_QUARANTINED`](../reference/errors.md) if the Host revision changes or the Host is quarantined during final admission. [`ACTIVATION_STALE`](../reference/errors.md) identifies a reused installation that changed during loading.

- Replace `ArtifactDescriptor` with `ArtifactOrigin`. Read the revision and manifest from `origin` on the Artifact, authorization request or preview selection. `registration.snapshot?.selectedOrigin` identifies the selection. `activeOrigin` identifies the origin Core actually committed.
- Enumerate the frozen array of Artifacts with `catalog.list()`. Find a revision with `catalog.get(name, revision)`. Drop adapter imports of `ReadonlyMapSnapshot` from `dougong/advanced`. Catalog writes throw [`PLATFORM_UNAVAILABLE`](../reference/errors.md) once Platform disposal starts.
- Use `platform.registrations()` for command handles in selection order. Read diagnostics by name with `snapshot.registrations[name]`. Status and errors live on `registration.snapshot`, which becomes `undefined` after removal. Save it before removal if needed. Replace `RegistrationStatus` with `RegistrationSnapshot["status"]`.
- Supply `Manifest.dependencies` as a plain record mapping names to semver ranges. Use `Object.hasOwn` for captured null-prototype records. Configuration, manifest and command arrays must have an own value at each index. Permission and activation event lists require distinct names. [Platform specification](../reference/platform.md)
- One activation calls its Loaders, and later its `activate` admissions, concurrently instead of in selection order. An Authorizer that prompts a user one request at a time serializes its own calls.

## Update Plan reports and diagnostic tools

| 0.15.0 access | 0.16.0 access |
| --- | --- |
| `entry.pluginName`, installation `requires` / `provides` | Read `name` and contract descriptors from `entry.plugin`. Read each descriptor's `id` as needed. The running context retains `metadata.pluginName` |
| `host.explain(id)`, Group snapshot `installations` | In one `host.diagnostics.get()` snapshot, filter `bindings` by `installation` and `installations` by `groupId` |
| `plan.report.affectedInstallations`, `reasons`, `ImpactReason` | Read `report.impact` entries of type `InstallationImpact`. A `providerChanged` entry lists the responsible contracts in `services`. The result of `apply` retains `affectedInstallations` |
| `report.prepareOrder`, `intent` and `execution` | Read `report.candidates.action` and `report.candidates.installations`. `prepare` gives preparation order and `declare` lists stopped-Host declarations. The `update` operation becomes `configure` or `replace` |

`host.stateRevision` identifies committed state; diagnostics also notify for execution activity between commits. Platform binds the Host operations at connection. Dispose the old Platform before switching Hosts. Pass only the operation to `batchSnapshotNotifications`. Each publisher reports its own subscriber failures.

Read the strings and numbers directly from `ConfigurationValidationError.issues` paths. Declare public fields on the producing error under `[RecordedFailure.fields]`, then use `RecordedFailure.capture(error)` or `new RecordedFailure(error)`. Read denial details from `error.fields.manifestName` and `error.fields.denied`. Diagnostics can mark data `truncated` or `repeated`. Keep the original command rejection when you need the full error. Late failures after quarantine are appended to Host diagnostics. [Core API](../reference/core-api.md)

## Serve native browser modules

Remove the `#abort-listener` scopes for `dougong` and `@dougongjs/reactive` from self-hosted import maps and serve the packages' `dist/` entry points. Bundlers continue to use package `exports`. [Browser module example](./getting-started.md)
