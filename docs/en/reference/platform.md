# Platform specification

`@dougongjs/platform` depends only on formal `dougong` public entrypoints. Runtime exports are `createPlatform`, `defineManifest`, `MemoryLoader`, `ImportLoader`, `PermissionSet`, `PlatformError` and `PermissionDeniedError`.

Type exports: `Platform`, `PlatformOptions`, `PlatformStatus`, `Registration`, `RegistrationStatus`, `RegistrationSnapshot`, `PlatformSnapshot`, `Artifact`, `ArtifactInput`, `ArtifactOrigin`, `Catalog`, `Manifest`, `ManifestInput`, `Loader`, `Authorizer`, `AdmissionRequest`, `ActivationOptions`, `ActivationPreviewOptions`, `ActivationPreview`, `ActivationBlocker`, `PlatformErrorCode`

Catalog creates one immutable `artifact.origin` with `kind`, `platformId`, `revision` and `manifest`. The preview selection, admission request and Core Installation publish this object through `origin`. The Registration snapshot exposes the selected identity as `selectedOrigin`. Loader references and configuration stay on the Artifact handle.

## Catalog, selection and execution

Platform and Catalog operations are standalone functions, like the Host operations; callers may destructure them or pass them to another function.

| Entry | Behavior |
| --- | --- |
| `catalog.add(input)` | Captures immutable delivery declarations and configuration |
| `catalog.get(name, revision)` / `catalog.list()` | Look up one revision or enumerate all available Artifacts in a frozen array |
| `catalog.remove(artifact)` | Removes a discovery record |
| `registrations()` | Enumerates a frozen array of current Registration handles for commands |
| `select(artifacts)` | Admits the complete selection batch and returns frozen Registration handles in input order |
| `preview(registrations, { remove })` | Checks declaration data only |
| `activate(registrations, { remove, signal })` | Admits, loads and compiles one Core Plan |
| `trigger(event, options)` | Derives activation targets from selected Manifests |
| `[Symbol.asyncDispose]()` | Cancels pending activation and removes execution owned by this Platform |

`PlatformOptions.id` distinguishes delivery namespaces in a shared Host. Optional `group` must already be committed in the given Host. Application code supplies the application API version through `PlatformOptions.apiVersion`. Platform captures that version and checks the compatibility range declared by `Manifest.apiVersion`. Host is the Core execution boundary.

Platform captures `Loader.load` and `Authorizer.authorize` at construction and invokes each with its original object as `this`. Load and activation admission use the same captured method. Application code can update policy through state owned by the Authorizer.

An Artifact's `origin.revision` is a caller-supplied content or release identity, never a clock-generated version. Reuse requires the revision and validated Manifest of the same committed Installation to match the selection. The order of dependencies, activation events and permissions does not affect that match. Registration's `selectionRevision` rejects stale activation. `activeOrigin` derives from Installation origin, which is already correct inside Core commit notifications.

Artifact configuration is input for installing or updating that release, not desired state that continually overrides Core. If application code updates configuration directly through Core while the origin still matches, later activation reuses the Installation and preserves its current configuration. Deliver a new configuration by adding and selecting a new Artifact revision. Platform does not maintain another independently mutable runtime configuration.

Discovery and preview are synchronous. Selection, activation and triggering always return a Promise, including for invalid input. A trigger matches the selections in effect when that command is admitted; an earlier queued selection is included even if its caller has not yet awaited it.

`select` captures array elements by index when submitted. It validates that every Artifact is available in this Catalog and that their immutable names are distinct. The queued command rechecks availability for the entire batch before writing any selection. An invalid member leaves every selection unchanged; an empty batch changes nothing. All targets are selected before diagnostic observers are notified or superseded operations are cancelled. Other Registrations keep their selections, and removal remains explicit. Withdrawing a Catalog entry after acceptance does not undo selected intent.

Artifact and Registration are nominal handles issued by Catalog and Platform respectively; an ordinary structural object cannot stand in for either handle. Runtime ownership checks still require the original identity from the current Catalog or Platform. A type brand cannot establish which instance issued a handle. Manifest, ArtifactInput and diagnostic snapshots remain data declarations or read-only projections.

## States and boundaries

Platform states are `active/disposing/disposed`. Registration states are `selected/activating/removing/installed/failed/quarantined/removed`, reflecting selection, active operations and Core execution facts. An aborted caller does not replace the last real failure; a successful activation of the current selection clears it. Platform freezes a copy of each selection, activation root and removal array before checking handle ownership.

Catalog accepts `add` and `remove` while Platform is `active`. During `disposing`, writes throw `PLATFORM_UNAVAILABLE` synchronously and existing Artifacts remain readable. Successful Core removal clears the Catalog. If Core rejects removal, the same entries remain and writes resume when Platform becomes active again.

Platform composes the caller and operation signals when it registers an activation, then publishes the activation snapshot. An observer can withdraw the request or dispose of Platform during publication. The first cancellation supplies the rejection reason. The operation ends before loading and settles the receipt awaited by disposal.

A failed Registration and its snapshot share one frozen `ErrorSnapshot`. JSON preserves its message, code and causes. The activation Promise rejects with the operation’s error.

The frozen `registrations` record indexes diagnostics by name. Read `snapshot.registrations[name]` or enumerate `Object.values(snapshot.registrations)`. The record has a null prototype and accepts names such as `__proto__`. An absent name yields `undefined`.

`RegistrationSnapshot` correlates `status` with `error`: `failed` carries a recorded failure, `selected/installed` have no error, and `activating/removing/quarantined` may retain a previous failure. Current snapshots omit removed Registrations. `execution` uses Core's committed `InstallationSnapshot` status domain, or is `undefined` when this Registration owns no committed Installation. Independent live-handle getters do not support narrowing across reads; use one captured snapshot for correlated decisions.

When `status === "installed"`, the same snapshot has an `ArtifactOrigin` in `activeOrigin` and `stopped`, `running` or `changing` execution. Type narrowing makes the origin directly readable. Installed means the committed origin matches the selection; it does not imply running execution. Origin and execution come from the same Core Installation handle. Other Registration states may still retain the previous committed origin.

`status === "quarantined"` and `execution === "quarantined"` imply each other within the same snapshot; `activeOrigin` may still be `undefined`. When `execution === undefined`, `activeOrigin` is also `undefined`. An existing execution does not guarantee an Artifact origin.

Diagnostics materialize snapshots when read or observed by a subscriber. Consecutive unobserved selections do not repeatedly traverse every Registration. Unchanged snapshots preserve identity, and unrelated Core activity does not notify Platform observers. A subscription establishes its comparison baseline from the current state. Disposal retains a final snapshot and detaches runtime resources. Each Registration reads execution state and origin from its bound Installation handle. A new installation with the same ID has its own identity.

Host diagnostic reads belong to observation. A failed read propagates to its reader or notification reporter; it cannot reject an already committed selection or activation, or prevent disposal from cancelling admitted preparation.

Platform subscribes to Host diagnostics during construction, loading and final admission. Closing an observation drops its references to the callback and subscription handle before invoking withdrawal. A retained diagnostic view can still read its final snapshot.

Platform withdraws its diagnostic subscription when preparation ends. An error thrown by withdrawal propagates to the caller. A failure carrying the request's cancellation reason leaves the previously recorded failure intact.

`Platform.status` describes availability, while the same Promise returned by `[Symbol.asyncDispose]()` carries the disposal outcome. After Core removal completes, Platform ends availability and revokes its observation binding; external withdrawal callbacks already read the terminal state through both live status and diagnostics. Failed diagnostic withdrawal rejects that receipt while final notifications still reach subscribers. Repeated disposal preserves the failure without retrying withdrawal. Rejected Core removal retains the original `active` state and selections so the rejection can be handled.

Preview does not run admission, module validation, configuration validation, Core binding or setup; activation runs them, so a preview is not proof that runtime validation passed. Activation captures selection revision and Artifact identity and rechecks after preparation; stale work cannot overwrite a newer selection.

`ActivationBlocker["code"]` contains only the four delivery dependency planning failures: `REGISTRATION_DEPENDENCY_MISSING`, `REGISTRATION_DEPENDENCY_INCOMPATIBLE`, `REGISTRATION_DEPENDENCY_INACTIVE` and `REGISTRATION_CYCLE`. Loading, permission and Core execution failures cannot be preview blockers; their own execution boundaries report them.

Manifest dependencies describe delivery relationships; Plugin requires describe actual capability binding. A bundler’s hot module replacement adapter owns the import graph, which cannot be guessed from either of those graphs. Example 12 submits the bundler's affected set as one activation plan.

One schema validates Manifest declarations and defines their types. A validated Manifest is captured as immutable Core data. The Catalog, committed Installation origin and Registration share it. Platform validates origins that arrive as ordinary data. `defineManifest` accepts readonly declarations, and its output can be reused as Manifest input. Every valid Registration name also works as a dependency key, including `__proto__`, `constructor` and `toString`; these names represent ordinary dependency edges.

Declaration reading, validation and error-formatting failures report [`MANIFEST_INVALID`](errors.md) and preserve their original `cause`. Zod error maps and locales may run only when a failure is first read, so that evaluation belongs to the same validation boundary.

Before submitting a Core Plan, Platform requests activation admission for direct installations and updates. If the Plan restarts another Artifact owned by this Platform, admission uses its committed origin. A missing or invalid committed origin, an incompatible API range, or an admission denial stops the entire change before setup. Explicitly targeting the affected Registration lets Platform restore its selected Artifact. Dependency planning failures are recorded on selected Registrations that require installation or an update. Preview is read-only. Once Core accepts the plan, rollback can run setup again for previously committed revisions using their prior admission. Direct Host commands and commands from other Platforms operate outside this Platform’s admission hook.

Platform keeps the Loader and Authorizer it was given and calls their methods on them. A Loader returns a Plugin declaration or a promise for one. Platform captures that declaration and checks its name against the admitted Manifest. ImportLoader reads the default export of a same-realm ES module. MemoryLoader copies a table of Plugin declarations keyed by reference. PermissionSet implements Authorizer with a declared permission set and provides no operating-system isolation.

`ImportLoader` implements `Loader<string>`. It accepts primitive string module specifiers and rejects `URL` and other objects at runtime without implicit string conversion. Applications capture `url.href` when declaring an Artifact; a changed target requires another Artifact revision. Native module resolution, caching and evaluation cancellation limits still apply. A string specifier does not guarantee content integrity or execution isolation. See the [loading reference example](../guide/platform.md#capture-module-specifiers-in-artifact-declarations).

Other `Loader<Reference>` implementations may define their own opaque reference protocols, including object identities. Platform does not deep-clone those references. Their meaning, mapping stability and integrity guarantees belong to the corresponding Loader and cannot be inferred from the generic type.

An Authorizer grants admission by returning or fulfilling with `undefined` and denies it by throwing or rejecting. Both admission phases reject any other fulfillment with a TypeError. An existing boolean policy must throw when its predicate is false and return normally when it is true.

During Core planning, final admission, apply and release, new selection or activation commands reject with [`PLATFORM_BUSY`](errors.md). Disposal cancels pending planning and admission, including a validator or policy that awaits disposal itself. Once Platform hands a Plan to Core or starts Core release, disposal also rejects with [`PLATFORM_BUSY`](errors.md) so a setup or cleanup callback cannot wait on itself. Earlier admitted activations can finish, and loading outside that window remains concurrent.

If a caller aborts during validation or final admission, Platform releases the command reservation and discards the late result. After handoff to `host.apply(plan, signal)`, the caller's signal continues into Core. Engine alone owns candidate cleanup, actual settlement, recovery and quarantine. Platform returns Core's real outcome without replacing a recovery or quarantine failure with the cancellation reason. Late cancellation cannot rewrite an established commit. Cancellation cannot undo module side effects or external I/O. Metadata-only removal can still forget a Registration that no longer has a committed Installation.

Registrations affected by one failed activation share one detached error snapshot. Withdrawing the last loading waiter detaches Platform’s continuation from the external promise: even if an adapter never settles, successful disposal no longer retains the Artifact or its delivery ports.

Registration status follows the command executing in Core, including removal during Platform disposal, even if an older request is still loading. Manifest dependency traversal uses an explicit stack; a cycle report contains the closed cycle itself. Platform IDs, Manifest names and dependency names must be well-formed Unicode so they can identify an Installation. `onError` is captured at construction and called as a plain function. A throw or rejection from `onError` itself is ignored, because Platform has no lower reporting boundary.

An activation waiting in the admission or commit queue can be withdrawn through `AbortSignal` while an earlier command is still waiting on application code.

If another Host command advances the revision during final admission, the Core Plan is obsolete. Platform cancels the policy wait and reports a quarantined Host or a removed Group. If the destination remains available, [`ACTIVATION_STALE`](errors.md) includes the expected and current revisions so a new activation can plan against the current Host.

Load admission and module loading also observe destination validity. Removing the Group or quarantining the Host ends the wait immediately, even if the adapter never returns. Both report [`PLATFORM_UNAVAILABLE`](errors.md), because the Platform has permanently lost its destination, and remain visible in failure diagnostics. Loading has not yet captured a Core Plan revision, so unrelated Host commits do not invalidate a shared load.
