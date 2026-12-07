# Platform specification

`@dougongjs/platform` depends only on formal `dougong` public entrypoints. Runtime exports are `createPlatform`, `defineManifest`, `memoryLoader`, `importPlugin`, `allowPermissions`, `PlatformError` and `PermissionDeniedError`.

Type exports: `Platform`, `PlatformOptions`, `PlatformStatus`, `Registration`, `RegistrationSnapshot`, `PlatformSnapshot`, `Artifact`, `ArtifactInput`, `ArtifactOrigin`, `Catalog`, `Manifest`, `ManifestInput`, `Loader`, `Authorizer`, `AdmissionRequest`, `ActivationOptions`, `ActivationPreviewOptions`, `ActivationPreview`, `ActivationBlocker`, `PlatformErrorCode`

Catalog creates one immutable `artifact.origin` with `kind`, `platformId`, `revision` and `manifest`. The preview selection, admission request and Core Installation publish this object through `origin`. The Registration snapshot exposes the selected identity as `selectedOrigin`. Loader references and configuration stay on the Artifact handle.

## Catalog, selection and execution

Platform and Catalog operations are standalone functions, like the Host operations; callers may destructure them or pass them to another function.

| Entry | Behavior |
| --- | --- |
| `catalog.add(input)` | Captures immutable delivery declarations and configuration |
| `catalog.get(name, revision)` / `catalog.list()` | Look up one revision or list available Artifacts in a frozen array, in the order they were added |
| `catalog.remove(artifact)` | Removes a discovery record |
| `registrations()` | Enumerates a frozen array of current Registration handles for commands |
| `select(artifacts)` | Admits the complete selection batch and returns frozen Registration handles in input order |
| `preview(target, { remove })` | Checks declaration data only |
| `activate(target, { remove, signal })` | Admits, loads and compiles one Core Plan |
| `[Symbol.asyncDispose]()` | Cancels pending activation and removes execution owned by this Platform |

`PlatformOptions.id` distinguishes delivery namespaces in a shared Host. Optional `group` must already be committed in the given Host. Application code supplies the application API version through `PlatformOptions.apiVersion`. Platform captures that version and checks the compatibility range declared by `Manifest.apiVersion`. `PlatformOptions.host` is the Core Host created by `createHost()`; activation and disposal commit through it.

Platform captures the standalone `load` and `authorize` callbacks at construction. Both admission phases use the same callback. Application code can read the current policy in its closure. Bind methods that require a receiver before passing them to Platform.

An Artifact's `origin.revision` is a caller-supplied content or release identity, never a clock-generated version. Reuse requires the revision and validated Manifest of the same committed Installation to match the selection. The order of dependencies, activation events and permissions does not affect that match. Selection revisions reject stale activation. The Registration snapshot projects `activeOrigin` from Installation origin, which is already correct inside Core commit notifications.

Artifact configuration is input for installing or updating that release, not desired state that continually overrides Core. If application code updates configuration directly through Core while the origin still matches, later activation reuses the Installation and preserves its current configuration. Deliver a new configuration by adding and selecting a new Artifact revision. Platform does not maintain another independently mutable runtime configuration.

Both `preview(target)` and `activate(target)` accept an array of Registration handles or a Manifest activation event. Preview matches the current selection synchronously. Activation captures a handle array on submission and resolves an event when the command is admitted, after any earlier queued selection. Selection and activation return promises, including for invalid input.

`select` captures array elements by index when submitted. It validates that every Artifact is available in this Catalog and that their immutable names are distinct. The queued command rechecks availability for the entire batch before writing any selection. An invalid member leaves every selection unchanged; an empty batch changes nothing. All targets are selected before diagnostic observers are notified or superseded operations are cancelled. Other Registrations keep their selections, and removal remains explicit. Withdrawing a Catalog entry after acceptance does not undo selected intent.

Artifact and Registration are nominal handles issued by Catalog and Platform respectively; an ordinary structural object cannot stand in for either handle. Runtime ownership checks still require the original identity from the current Catalog or Platform. A type brand cannot establish which instance issued a handle. Manifest, ArtifactInput and diagnostic snapshots remain data declarations or read-only projections.

## States and boundaries

Platform states are `active/disposing/disposed`. Registration states are `selected/activating/removing/installed/failed/quarantined`, reflecting selection, active operations and Core execution facts. An aborted caller does not replace the last real failure; a successful activation of the current selection clears it. Platform freezes a copy of each selection, activation root and removal array before checking handle ownership.

Catalog accepts `add` and `remove` while Platform is `active`. During `disposing`, writes throw `PLATFORM_UNAVAILABLE` synchronously and existing Artifacts remain readable. Successful Core removal clears the Catalog. If Core rejects removal, the same entries remain and writes resume when Platform becomes active again.

Platform composes the caller and operation signals when it registers an activation, then publishes the activation snapshot. An observer can withdraw the request or dispose of Platform during publication. The first cancellation supplies the rejection reason. The operation ends before loading and settles the receipt awaited by disposal.

Read one immutable projection through `registration.snapshot` or `platform.diagnostics.get().registrations[name]`. Both return the same object for the current state and return `undefined` after removal. Earlier snapshots keep their values, including a recorded failure and its causes.

The frozen `registrations` record indexes diagnostics by name. Read `snapshot.registrations[name]` or enumerate `Object.values(snapshot.registrations)`. The record has a null prototype and accepts names such as `__proto__`. An absent name yields `undefined`.

`RegistrationSnapshot` correlates `status` with `error`: `failed` carries a recorded failure, `selected/installed` have no error, and `activating/removing/quarantined` may retain a previous failure. Current snapshots omit removed Registrations. `execution` uses Core's committed `InstallationSnapshot` status domain, or is `undefined` when this Registration owns no committed Installation. Capture one snapshot to narrow related fields together.

When `status === "installed"`, the same snapshot has an `ArtifactOrigin` in `activeOrigin` and `stopped`, `running` or `changing` execution. Type narrowing makes the origin directly readable. Installed means the committed origin matches the selection; it does not imply running execution. Origin and execution come from the same Core Installation handle. Other Registration states may still retain the previous committed origin.

`status === "quarantined"` and `execution === "quarantined"` imply each other within the same snapshot; `activeOrigin` may still be `undefined`. When `execution === undefined`, `activeOrigin` is also `undefined`. An existing execution does not guarantee an Artifact origin.

Diagnostics materialize snapshots when read or observed by a subscriber. Consecutive unobserved selections do not repeatedly traverse every Registration. Unchanged snapshots preserve identity, and unrelated Core activity does not notify Platform observers. A subscription establishes its comparison baseline from the current state. Disposal retains a final snapshot and detaches runtime resources. Each Registration reads execution state and origin from its bound Installation handle. A new installation with the same ID has its own identity.

Registration state comes from the bound Installations, the Host status and the destination Group, which change only with `host.stateRevision` or `host.status`. Platform compares those two values when the Host notifies and before each read. Borrows and other execution activity between commits therefore neither notify Platform observers nor project Registrations again, and the Host snapshot stays lazy. An observation failure reaches its reader or notification reporter.

Platform holds one Host diagnostics subscription for its lifetime. Pending loaders share observation of their destination Group and Host. Disposal detaches the subscription and preserves the final diagnostic snapshot.

An error thrown while withdrawing the subscription reaches the caller of disposal. A request cancelled by its caller preserves the Registration’s previous error.

`Platform.status` describes availability, while the same Promise returned by `[Symbol.asyncDispose]()` carries the disposal outcome. After Core removal completes, Platform ends availability and revokes its observation binding; external withdrawal callbacks already read the terminal state through both live status and diagnostics. Failed diagnostic withdrawal rejects that receipt while final notifications still reach subscribers. Repeated disposal preserves the failure without retrying withdrawal. Rejected Core removal retains the original `active` state and selections so the rejection can be handled.

Preview does not run admission, module validation, configuration validation, Core binding or setup; activation runs them, so a preview is not proof that runtime validation passed. Activation captures selection revision and Artifact identity and rechecks after preparation; stale work cannot overwrite a newer selection.

`ActivationBlocker["code"]` contains only the four delivery dependency planning failures: `REGISTRATION_DEPENDENCY_MISSING`, `REGISTRATION_DEPENDENCY_INCOMPATIBLE`, `REGISTRATION_DEPENDENCY_INACTIVE` and `REGISTRATION_CYCLE`. Loading, permission and Core execution failures cannot be preview blockers; their own execution boundaries report them.

Manifest dependencies describe delivery relationships; Plugin requires describe actual capability binding. A bundler’s hot module replacement adapter owns the import graph, which cannot be guessed from either of those graphs. Example 12 submits the bundler's affected set as one activation plan.

One schema validates Manifest declarations and defines their types. A validated Manifest is captured as immutable Core data. The Catalog, committed Installation origin and Registration share it. Platform validates origins that arrive as ordinary data. `defineManifest` accepts readonly declarations, and its output can be reused as Manifest input. Every valid Registration name also works as a dependency key, including `__proto__`, `constructor` and `toString`; these names represent ordinary dependency edges.

Declaration reading, validation and error-formatting failures report [`MANIFEST_INVALID`](errors.md) and preserve their original `cause`. Zod error maps and locales may run only when a failure is first read, so that evaluation belongs to the same validation boundary.

Platform authorizes the candidate origins captured by Core. A running Host supplies its preparation sequence, including indirect restarts of Installations owned by this Platform. A stopped Host supplies its staged installation and replacement declarations. An expired Plan rejects with its revision signal’s reason before policy runs. A missing or invalid origin, an incompatible API range, or an admission denial stops the change before setup. Explicitly targeting a Registration can restore its selected Artifact. Dependency planning failures are recorded on selected Registrations that require installation or an update. Preview is read-only. Once Core accepts the plan, rollback can run setup again for previously committed revisions using their prior admission. Direct Host commands and commands from other Platforms operate outside this Platform’s admission hook.

The loader returns a Plugin declaration or a promise for one. Platform captures the declaration and checks its name against the admitted Manifest. `importPlugin` reads the default export of a same-realm ES module. `memoryLoader` copies a table of Plugin declarations keyed by reference. `allowPermissions` creates an authorizer from a set of granted permissions.

`importPlugin` implements `Loader<string>`. It accepts primitive string module specifiers and rejects `URL` and other objects at runtime without implicit string conversion. Applications capture `url.href` when declaring an Artifact; a changed target requires another Artifact revision. Native module resolution, caching and evaluation cancellation limits still apply. A string specifier does not guarantee content integrity or execution isolation. See the [loading reference example](../guide/platform.md#capture-module-specifiers-in-artifact-declarations).

Other `Loader<Reference>` implementations may define their own opaque reference protocols, including object identities. Platform does not deep-clone those references. Their meaning, mapping stability and integrity guarantees belong to the corresponding Loader and cannot be inferred from the generic type.

An Authorizer grants admission by returning or fulfilling with `undefined` and denies it by throwing or rejecting. Both admission phases reject any other fulfillment with a TypeError. An existing boolean policy must throw when its predicate is false and return normally when it is true.

One activation calls its Loaders together, then its `activate` admissions together. The first failure ends the remaining waits and becomes the activation's error. An Authorizer that needs one decision at a time, such as a user prompt, serializes its own calls.

During Core planning, final admission, apply and release, new selection or activation commands reject with [`PLATFORM_BUSY`](errors.md). Disposal cancels pending planning and admission, including a validator or policy that awaits disposal itself. Once Platform hands a Plan to Core or starts Core release, disposal also rejects with [`PLATFORM_BUSY`](errors.md) so a setup or cleanup callback cannot wait on itself. Earlier admitted activations can finish, and loading outside that window remains concurrent.

If a caller aborts during validation or final admission, Platform releases the command reservation and discards the late result. After handoff to `host.apply(plan, signal)`, the caller's signal continues into Core. Engine alone owns candidate cleanup, actual settlement, recovery and quarantine. Platform returns Core's real outcome without replacing a recovery or quarantine failure with the cancellation reason. Late cancellation cannot rewrite an established commit. Cancellation cannot undo module side effects or external I/O. Metadata-only removal can still forget a Registration that no longer has a committed Installation.

Registrations affected by one failed activation share one detached error snapshot. Withdrawing the last loading waiter detaches Platform’s continuation from the external promise: even if an adapter never settles, successful disposal no longer retains the Artifact or its delivery ports.

Registration status follows the command executing in Core, including removal during Platform disposal, even if an older request is still loading. Manifest dependency traversal uses an explicit stack; a cycle report contains the closed cycle itself. Platform IDs, Manifest names and dependency names must be well-formed Unicode so they can identify an Installation. Platform sends diagnostic observer failures to `host.reportError(error)`. Platforms sharing a Host use the same `HostOptions.onError`. If the callback throws or rejects, the Host log receives an `AggregateError` containing both failures.

An activation waiting in the admission or commit queue can be withdrawn through `AbortSignal` while an earlier command is still waiting on application code.

Final admission follows the Core Plan’s `revisionSignal`. A concurrent commit, including removal of the destination Group, interrupts the policy wait with `PLAN_STALE` and the two revisions. Quarantine interrupts it with `HOST_QUARANTINED`. A later activation checks the destination again before loading.

Load admission and module loading also observe destination validity. Removing the Group or quarantining the Host ends the wait immediately, even if the adapter never returns. Both report [`PLATFORM_UNAVAILABLE`](errors.md), because the Platform has permanently lost its destination, and remain visible in failure diagnostics. Loading has not yet captured a Core Plan revision, so unrelated Host commits do not invalidate a shared load.
