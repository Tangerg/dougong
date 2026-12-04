# Migrating from 0.15 to 0.16.0

When upgrading to 0.16.0, update the `dougong`, `@dougongjs/platform` and `@dougongjs/reactive` packages your application uses together. Run type checks for signature changes and application integration tests for lease, cancellation and lifecycle behavior.

Read the plugin name as `entry.plugin.name` in Host installation snapshots and in a Plan operation’s `before/after` declaration. To obtain the former installation arrays of contract IDs, use `entry.plugin.requires.map(({ id }) => id)` and `entry.plugin.provides.map(({ id }) => id)`. Each requirement also carries its alias, kind and optionality. Plugin instance contexts expose their name as `metadata.pluginName`.

`definePlugin` captures the Standard Schema vendor, validator and JSON Schema exporters when the Plugin is declared. To update them, declare a Plugin with the new `configuration` schema and publish it with `change.replace(installation, { plugin, configuration: input })`. Keep the original schema to call vendor-specific methods. The Plugin exposes the frozen standard protocol through `plugin.configuration`.

## Handle an unavailable contribution

Check the returned lease before reading its value. `retainContributions` skips entries that are unavailable. A custom source also returns `undefined` from `retain(id)` for an unavailable entry. Other failures propagate to the reader.

```ts
using lease = view.retain(id);
if (lease) render(lease.value);
```

A custom source's `get()` must supply its published IDs as own array elements. The reader captures all IDs before borrowing the first contribution. The iterable returned by `select` controls display order.

## Use one declaration for installation and replacement

Move the installation ID to the first argument and the optional Group to the third. Put the Plugin, its configuration and its origin in the declaration passed to either command. Replace stored `InstallationArguments<P>` tuples, `InstallationOptions<P>` and `InstallationReplacement<P>` with `InstallationDeclaration<P>`. Pass a declaration object directly to a generic adapter.

```ts
const initial = host.change();
const group = initial.group("workspace");
const declaration = { plugin: searchPlugin, configuration, origin };
const installation = initial.install("search", declaration, group);
await host.apply(await host.plan(initial));

const change = host.change();
change.replace(installation, { ...declaration, configuration: nextConfiguration });
await host.apply(await host.plan(change));
```

## Pass issued handles to commands

Pass the original `ChangeSet`, `Plan`, `Installation`, `Group`, `Artifact` and `Registration` to their commands. TypeScript now rejects object-spread copies. Serialize `plan.report` for inspection and retain the original `plan` for execution. Bound functions such as `change.install` can still be passed independently.

## Configure an installation or replace its Plugin

Migrate configuration-only calls to `change.update` to `change.configure(installation, input)`. This keeps the Plugin and origin. To replace a Plugin, call `change.replace(installation, { plugin, configuration, origin })`. The declaration type is `InstallationDeclaration`. Pass the previous input or origin explicitly to reuse it. Omitting optional input supplies `undefined` and allows the new schema to apply its default. Plan reports use `configure` or `replace` for the operation and retain `updated` as the impact reason.

## Read one Artifact origin

Read the manifest and revision from `artifact.origin`. Use `request.origin` in an Authorizer, `selection.origin` in an activation preview and `selectedOrigin` in a Registration snapshot. Replace `ArtifactDescriptor` type imports with `ArtifactOrigin`. After a successful installation, `registration.snapshot?.activeOrigin === artifact.origin`. The serialized Core origin keeps its existing fields.

`lifetime.track` accepts native Promises, including those with receipt methods, and joins their actual settlement. To track a structural thenable, use `lifetime.track(signal => Promise.resolve(start(signal)))`. Keep the SDK object separately when its custom methods are needed.

Read the borrow result with `await host.use(service, callback)`. If the borrower needs methods attached to the original SDK receipt, use that receipt inside the callback.

## Pass the publication owner directly

Change the final argument of `events.on` and `contributions.add` from `{ lifetime: child }` to `child`. Replace any `LifetimeOwnership` type import with `LifetimeContext`. Omitting the argument registers the publication on the current Instance.

## Release subscriptions and contribution leases synchronously

Subscriptions returned by custom Readables, Host diagnostics views and contribution views, as well as contribution leases, must finish `[Symbol.dispose]()` synchronously. Returning a Promise or another thenable gives the releasing caller a `TypeError`. Resources that need asynchronous cleanup can register with a Lifetime using `Symbol.asyncDispose`.

## Pass loading and admission functions

Replace the `loader` and `authorizer` options with `load` and `authorize` functions. Bind methods that require a receiver, for example `load: adapter.load.bind(adapter)`. Use `load: memoryLoader([[reference, plugin]])` for an in-memory table, `load: importPlugin` for native modules and `authorize: allowPermissions(grants)` for a fixed permission set. Custom loaders return a Plugin declaration or a promise for it. ES modules still export the Plugin as their default.

## Read Manifest data records

Supply an own element at every index in configuration arrays, Manifest `activation` and `permissions`, and arrays of handles submitted to Platform commands. Manifest identifier lists require distinct values. A duplicate reports the field and index.

A validated Manifest, its dependency dictionary and its committed Artifact origin are frozen data records with a null prototype. Use `Object.hasOwn(manifest.dependencies, name)` for membership. JSON retains the same keys, values and array order.

## Declare diagnostic fields on the error

Read `denial.fields.manifestName` and `denial.fields.denied` on a caught `PermissionDeniedError`. Remove the field-name argument from `RecordedFailure.capture(error)` and `new RecordedFailure(error)`. Producers that need custom fields can declare them when constructing the error. Import `RecordedFailure.fields` from the application’s Core. A key obtained from the global symbol registry no longer publishes fields.

```ts
const error = Object.assign(new Error("Delivery failed"), {
  [RecordedFailure.fields]: { revision: "r1" },
});
const snapshot = RecordedFailure.capture(error);
```

## Install captured Plugin declarations

Annotate a raw declaration with `PluginAuthoring<...>` and pass it to `definePlugin` before installation or replacement. For a spread, pass the new object through `definePlugin` again. Use the local `capturePluginDeclaration` for unknown modules or declarations issued by another copy of Core. JavaScript callers also pass a captured object to install, replace or describe.

## Await results directly

The Promises returned by `host.use`, `ContributionView.use`, `Task.result`, `LifetimeContext.run` and `SerialQueue.run` fulfill with the result itself instead of a `{ value }` receipt, and `LifetimeContext.acquire` fulfills with the adopted resource instead of a `{ resource }` receipt. The `ResolvedValue` type and `resolveValue` from `dougong/advanced` are removed; use `await` or `Promise.resolve` to wait for an arbitrary result.

```ts
const answer = await host.use(SEARCH, (search) => search.query(query));
const connection = await lifetime.acquire(async (signal) => openConnection(signal));
```

Failures still reject with their original reason. Asynchronous results always follow standard Promise semantics.

## Remove the resource-domain option

`createResourceAuthority`, `ResourceAuthority` and the required `HostOptions.resourceAuthority` are removed, and `createHost()` can be called without options. Delete the code that creates an authority and drop `resourceAuthority` from `createHost` options:

```ts
const host = createHost({ name: "application" });
```

Core records resource ownership itself: an external resource object has one Lifetime owner at a time, and control handles returned by Core cannot be adopted with `use` or `acquire`. These rules hold within one copy of Core; do not hand ownership of one resource between two separately bundled Core copies.

## Update self-hosted import maps

`dougong` and `@dougongjs/reactive` no longer ship a `runtime/` directory or declare the private `#abort-listener` import. When serving native modules directly, remove both packages' `scopes` entries from the import map and map only the package entry points; applications using a bundler need no change.

## Finish retained-contribution change callbacks synchronously

The `onChange` callback of `retainContributions(source, select, onChange)` is the source's snapshot subscriber. It must finish synchronously: a Promise-returning callback is rejected by type checking and at runtime, and failures go to the source's reporter. Hand asynchronous work to `lifetime.spawn` from inside the callback.

## Pass plain data

`Manifest.dependencies` accepts a plain object keyed by Registration name. Convert arrays or Maps to explicit name-to-semver-range records before calling `defineManifest()` or `catalog.add()`.

Declarations, options and configuration must still be plain data records, but Core no longer pays extra for suspicious input: accessor properties are read like ordinary fields, symbol keys and non-enumerable properties are ignored, and configuration has no nesting limit. Read `snapshot.truncated` at the root for omitted diagnostic data. A repeated reference, including a cycle, carries the original name, message, optional code and `repeated: true`. Inspect the original command rejection for full data.

Read successive quarantine failures from `host.diagnostics.get().error?.errors` in reporting order. The first item keeps its identity when later failures arrive.

## Adjust reporting shapes

A Host diagnostics adapter must forward `version: host.diagnostics.version` alongside `get` and `subscribe`. This version counts invalidations, including activity between graph commits. Continue to use `host.stateRevision` to identify a committed graph.

If an adapter switched Hosts by replacing command methods, dispose the original Platform and call `createPlatform({ id, apiVersion, host, load })` with the new Host. An existing Platform uses the commands bound at attachment to commit and remove its Installations.

Read `const snapshot = host.diagnostics.get()` once. Replace `host.explain(id)` with `snapshot.bindings.filter(row => row.installation === id)`. Replace a group snapshot's `installations` array with `snapshot.installations.filter(row => row.groupId === group.id).map(row => row.id)`.

To display contributions after quarantine, keep the view returned by `host.contributions(point)` while the Host is healthy and read its final IDs with `view.get()`. Requesting a view after quarantine now throws `HOST_QUARANTINED` synchronously.

Read each string or number in `ConfigurationValidationError.issues[].path` directly. Replace `segment.key` with `segment`. Symbols and non-finite numbers use their text representation. Validators can still return Standard Schema `{ key }` segments.

`batchSnapshotNotifications` takes only the operation callback and no notification error boundary. A subscriber failure goes to its publisher's error reporter; when that reporter fails too, the failure is reported as an uncaught error in a separate microtask instead of being thrown from the batch caller. The constant `PlanReport.execution` and `ActivationPreview.deferred` fields are removed: framework publication is always atomically visible and never rolls back external effects, and preview never runs admission, module and configuration validation, Core binding or setup. `PlatformErrorCode` keeps the same codes.

Public Plans describe explicit installation changes. Replace `PlanReport.intent`, `affectedInstallations`, `reasons`, and `ImpactReason` branches with a traversal of `plan.report.impact`. Each Installation has one entry. For a `providerChanged` entry, read `services` for all contracts that caused the restart. The `ApplyResult.affectedInstallations` returned by `host.apply()`, `start()`, and `stop()` still lists Installation IDs.

To migrate `prepareOrder` or `report.preparations`, check `plan.report.candidates.action === "prepare"` and read `plan.report.candidates.installations.map(({ id }) => id)` for the preparation order. The `declare` action lists declarations a stopped Host will commit. Each entry also carries the candidate origin captured by Core. On a running Host, Platform authorizes its entries in preparation order. On a stopped Host, it authorizes the staged declarations in operation order.

## Update error-code handling

`LIFETIME_BUSY` is removed. A Host change affecting busy work has always rejected with `HOST_BUSY`; branch on `HOST_BUSY` instead.

Handle `PLAN_STALE` and `HOST_QUARANTINED` when final Platform admission is interrupted. `ACTIVATION_STALE` applies when a previously reusable Installation changes while modules are loading.

## Do not reassign frozen handle members

Members of Host, ChangeSet, snapshot and contribution views, event and contribution operations, Platform, Catalog and Signal are declared as readonly function properties. These objects were always frozen at runtime; reassigning a member is now a type error. Wrap the whole object to change its behavior.

## Activate by event name

Replace `platform.trigger(event, options)` with `platform.activate(event, options)`. Pass the same event to `platform.preview(event)` to inspect the currently selected roots and their dependencies.

## Remove Registrations through the activation option

`platform.remove(...registrations)` is removed; it was the same command as an activation with the `remove` option. Pass no activation roots to remove on its own, and pass `signal` when the removal must be cancellable:

```ts
await platform.activate([], { remove: [obsolete] });
```

## Configure Platform error reporting on the Host

Move the Platform constructor’s `onError` or former `logger` to `createHost`. Configure it once per Host. When `onError` is omitted, observer failures go to the Host log. If a custom callback throws or rejects, the log receives an `AggregateError` with both the observer and callback failures. Custom Host doubles must also supply a detachable `reportError(error)` function. The former `isLogger` and `captureLogger` exports were removed. `Logger` describes the plugin’s `context.logger`.

```ts
const host = createHost({ onError: (error) => log.error(error) });
const platform = createPlatform({ id, host, apiVersion, load });
```

## Install the first declarations through a Plan

Move the former `HostOptions.groups` and `HostOptions.installations` into a ChangeSet. Create each parent Group first and pass its handle to its children and installations. Store the Plugin, its configuration and origin in an `InstallationDeclaration<P>`.

```ts
const host = createHost();
const change = host.change();
const parent = change.group("workspace");
change.install("search", { plugin, configuration }, parent);
await host.apply(await host.plan(change));
await host.start();
```

The first nonempty apply advances the revision from zero to one. Handle schema and graph failures at `plan()`. Start and restart reuse the validated output. Parent handles express an acyclic tree directly, retiring the constructor errors `GROUP_CYCLE` and `GROUP_MISSING`.

## Replace a reactive connection

`bridge` and `observe` bind `get`, `subscribe` and the owner methods they use when they attach. If an application used to overwrite these methods to switch sources or parent Lifetimes, reconnect explicitly. Close an observation with `await observation[asyncDisposeSymbol]()`, then call `observe(nextOwner, nextSource, observer)`. A bridge closes with its owner. Give a bridge a child Lifetime when it needs to be replaced independently. A retained contribution reader also binds its original source. Call `reader[disposeSymbol]()` before creating a reader for its replacement.

## Use the standard disposal types

Remove imports of `Disposable` and `AsyncDisposable` from `dougong` and `@dougongjs/reactive`. The TypeScript `ESNext.Disposable` library supplies both global types. Keep importing the runtime keys `disposeSymbol` and `asyncDisposeSymbol` for use across supported browsers.

```ts
const subscription: Disposable = host.diagnostics.subscribe(render);
subscription[disposeSymbol]();
```

## Read the Platform collections

Read registration diagnostics with `snapshot.registrations[name]` and enumerate names with `Object.keys(snapshot.registrations)`. Keys follow JavaScript object enumeration order. Use `platform.registrations()` for command handles in selection order. `platform.catalog.list()` returns a frozen array of available Artifacts. Use `platform.catalog.get(name, revision)` for an exact revision. The `ReadonlyMapSnapshot` export from `dougong/advanced` has been removed.

Read `status`, `activeOrigin`, `selectionRevision`, and `error` from `registration.snapshot`. Removal makes the snapshot `undefined`. Save the current snapshot before removal to retain the last revision or error. Replace `RegistrationStatus` with `RegistrationSnapshot["status"]`. For an activation failure, read `registration.snapshot?.error?.cause`. Applications can use `RecordedFailure.capture(error)` to record their own failures.

Submit Catalog additions and withdrawals before disposing the Platform. During disposal both commands now throw `PLATFORM_UNAVAILABLE`.
