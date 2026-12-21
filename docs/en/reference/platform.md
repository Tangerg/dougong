# Platform specification

`@dougongjs/platform` depends only on the public `dougong` entrypoints. [External plugin delivery](../guide/platform.md) shows how to use it.

Runtime values: `createPlatform`, `defineManifest`, `memoryLoader`, `importPlugin`, `allowPermissions`, `PlatformError`, `PermissionDeniedError`.

Types: `Platform`, `PlatformOptions`, `PlatformStatus`, `PlatformSnapshot`, `PlatformErrorCode`, `Registration`, `RegistrationSnapshot`, `Artifact`, `ArtifactInput`, `ArtifactOrigin`, `Catalog`, `Manifest`, `ManifestInput`, `Loader`, `Authorizer`, `AdmissionRequest`, `ActivationOptions`, `ActivationPreviewOptions`, `ActivationPreview`, `ActivationBlocker`.

## Creation

`PlatformOptions` for `createPlatform(options)`:

| Field | Meaning |
| --- | --- |
| `id` | The delivery namespace within one Host |
| `host` | A Host from `createHost()`; activation and disposal commit through it |
| `group` | Optional; a committed Group of that Host |
| `apiVersion` | The application API version checked against `Manifest.apiVersion` ranges |
| `load` | A `Loader<Reference>` that returns a plugin declaration or its Promise |
| `authorize` | An optional `Authorizer` |

Platform captures `load` and `authorize` when it is created; pass bound methods to adapters that rely on `this`. Platform and Catalog operations are standalone functions.

## Entrypoints

| Entrypoint | Behavior |
| --- | --- |
| `catalog.add(input)` | Captures an immutable `ArtifactInput` and returns an `Artifact` |
| `catalog.get(name, revision)`, `catalog.list()` | Find by name and revision; list available Artifacts in insertion order |
| `catalog.remove(artifact)` | Withdraws the discovery record |
| `sessionSignal()` | Returns the current active session's read-only cancellation signal for application queues |
| `registrations()` | The current Registration handles |
| `select(artifacts)` | Accepts a selection as a whole and returns Registrations in input order |
| `preview(target, { remove })` | Checks declaration data only and returns an `ActivationPreview` |
| `activate(target, { remove, signal })` | Admits, loads and compiles to one Core Plan |
| `[Symbol.asyncDispose]()` | Cancels pending activations and removes the installations this Platform owns |

`catalog.list()` and `registrations()` return frozen arrays, and repeated reads return the same array while membership is unchanged. Artifacts and Registrations are nominal handles whose ownership is checked by identity at runtime; plain objects cannot impersonate them.

## Artifacts and selection

`catalog.add` produces a frozen `artifact.origin` (`ArtifactOrigin`: `kind`, `platformId`, `revision`, `manifest`) that previews, admission requests and Core Installations all carry. `revision` is a caller-assigned content or release identity, and the same name and revision cannot be added twice.

`select` captures its array on entry and, when it runs, verifies that every Artifact belongs to the current Catalog, is still available and has a distinct name; if any member is invalid the whole selection is unchanged, and an empty array changes nothing. Registrations not listed keep their selection, and selecting an Artifact with an existing name updates that Registration. The selection revision rejects stale activation results.

An Artifact's configuration is the input used when installing or updating that revision, not a desired state that keeps overriding Core. When a committed Installation's revision and Manifest both match the selection, activation reuses it and keeps any configuration the application changed through Core; deliver new configuration as a new revision.

Concurrent activations of one selection revision share a load. Retries can reuse a successfully loaded declaration. Platform cancels an unfinished load when its last waiter cancels. Changing the selection or removing the Registration ends that reuse. Holding an Artifact handle does not extend the lifetime of Platform's cache.

## Activation

`preview(target)` and `activate(target)` accept a Registration array or a Manifest activation event name. Activation matches events when the command is accepted, so earlier queued selections take effect. Selection and activation report input errors by rejecting their Promise.

Admission order: on a running Host, preparation order, including this Platform's indirectly restarted installations; on a stopped Host, operation order. An invalid origin, an incompatible API or a denied admission ends the whole change before setup. Commands submitted directly to the Host or through another Platform do not pass this Platform's admission.

`ActivationBlocker["code"]` contains only the four delivery dependency planning errors: `REGISTRATION_DEPENDENCY_MISSING`, `REGISTRATION_DEPENDENCY_INCOMPATIBLE`, `REGISTRATION_DEPENDENCY_INACTIVE` and `REGISTRATION_CYCLE`. Loading, permission and Core execution errors are reported at their own execution boundaries.

During Core planning, final admission, apply or disposal, new selection and activation commands reject with [`PLATFORM_BUSY`](errors.md). After a Plan is handed to Core, disposing the Platform also rejects with `PLATFORM_BUSY` so callbacks cannot wait on themselves. A [signal from the same Core](core-api.md#errors) can withdraw a queued activation. An invalid signal makes `activate` reject with `TypeError` before queuing.

Final admission follows the Core Plan's `revisionSignal`: a concurrent commit interrupts the authorization wait with `PLAN_STALE`, and quarantine with `HOST_QUARANTINED`. During loading and load authorization, deleting the target Group or quarantining the Host ends the wait immediately with [`PLATFORM_UNAVAILABLE`](errors.md); unrelated Host commits do not affect loading. Cancellation callbacks can read `platform.diagnostics.get()` immediately. Its Registrations already reflect the Host commit that triggered cancellation. After handing off to `host.apply(plan, signal)`, Platform returns Core's actual result and never replaces a restoration failure or quarantine with the abort reason.

Registrations affected by one failed activation share one error snapshot detached from runtime resources.

## Status and diagnostics

When `[Symbol.asyncDispose]()` starts disposal, the Platform moves from `active` to `disposing`. Catalog writes throw `PLATFORM_UNAVAILABLE` synchronously unless the Platform is `active`.

Call `platform.sessionSignal()` when submitting work and pass the signal to `SerialQueue.run`. Calls in the same active session return the same signal. Starting disposal aborts that signal with an `AbortError` and withdraws queued work. Requesting a signal outside an active session throws `PLATFORM_UNAVAILABLE` synchronously. If disposal is refused at entry with `PLATFORM_BUSY`, the active session continues.

- If Core refuses removal, the Platform returns to `active` in a new session with its selections intact. The earlier signal stays cancelled. Observers can submit work from the first notification of the new session. You can retry disposal once the obstruction clears, for example after a Service borrow ends.
- Once removal commits, the Platform becomes `disposed` and unsubscribes from Host diagnostics. It stays `disposed` even if unsubscribing throws. Further disposal calls return the same Promise, including any rejection from unsubscribing.

If you wrap a Host, `host.diagnostics.subscribe()` must return a subscription with a synchronous `[Symbol.dispose]()`. The Platform captures that method once when subscribing.

A Registration is `selected`, `activating`, `removing`, `installed`, `failed` or `quarantined`. `registration.snapshot` and `platform.diagnostics.get().registrations[name]` are the same frozen snapshot, and both are `undefined` after removal. `registrations` is a prototype-free record keyed by name; enumerate it with `Object.values`.

`RegistrationSnapshot` narrows by status:

| Status | Guarantee |
| --- | --- |
| `failed` | `error` is present |
| `selected`, `installed` | No `error` |
| `installed` | `activeOrigin` is an `ArtifactOrigin`, and `execution` is `stopped`, `running` or `changing` |
| `quarantined` | Holds exactly when `execution === "quarantined"` |

When `execution` is `undefined`, `activeOrigin` is `undefined` too. `installed` means only that the committed origin matches the selection, not that it is running.

A caller's abort preserves the Registration's last real failure. If the caller cancels during `setup` and Core restores the previous state, `activate` rejects with the original transaction error and the Registration records no new failure. Use [`isRestoredCancellation`](core-api.md) to recognize this receipt. Independent execution errors and quarantine still count as failures. Successful activation of the current selection clears the error.

Snapshots are materialized when read or observed and keep the same object while unchanged. Reselection, activation progress and disposal update Platform diagnostics. A successful retry clears the previous error as that activation finishes. Host notifications trigger a new projection only when `host.stateRevision` or `host.status` changes. Diagnostic subscriber failures go to `host.reportError`.

## Manifest

`ManifestInput` describes a read-only declaration. `Manifest` makes the defaulted fields required. `defineManifest` reads each field once and validates names, versions, permissions, activation events and dependencies before import. The Catalog, committed Installation origin and Registration share the validated Manifest. Failed reads and validation report [`MANIFEST_INVALID`](errors.md). Read failures preserve the original cause. Field validation identifies the field and supplies a `TypeError` cause. Names must be well-formed Unicode.

Manifest `dependencies` describe delivery dependencies; Plugin `requires` describes capability bindings. A bundler's dynamic import graph belongs to a hot module replacement adapter and cannot be inferred from either; example 12 submits a bundler's affected set as one activation.

## Loaders and authorizers

| Export | Behavior |
| --- | --- |
| `memoryLoader(entries)` | Copies a synchronous iterable of `[reference, plugin]` entries. Pass `[]` for an empty table. Missing or null input throws `TypeError` |
| `importPlugin` | A `Loader<string>` that imports the default export of an ES module in the same realm and rejects `URL` objects and other non-string specifiers |
| `allowPermissions(grants)` | Copies a synchronous iterable of granted permissions into an `Authorizer`. Omit the argument to grant no permissions |

Platform captures the loaded declaration and checks its plugin name against the admitted Manifest. Other `Loader<Reference>` implementations may define their own opaque references, including object identity; Platform neither clones nor interprets them.

An `Authorizer` receives an `AdmissionRequest` (the Artifact's `origin` and the `operation`, `load` or `activate`) and a `CancellationSignal`. Returning or fulfilling with `undefined` approves; throwing or rejecting denies; any other return value is rejected with a TypeError. Permission denials are reported as `PermissionDeniedError`.
