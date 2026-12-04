# Error codes

Failures reject with structured errors. `DougongError` exposes `code`, immutable `details` and an optional original `cause`. `ConfigurationValidationError` additionally exposes serializable validation issues. `PlatformError` uses `PlatformErrorCode`; `PermissionDeniedError` exposes `fields.manifestName` and `fields.denied`.

The `DougongError` constructor validates the declared detail fields. Revision numbers must be nonnegative safe integers, and installation and dependency paths must contain strings. Unknown fields and invalid values throw a TypeError. Recording an external error omits malformed detail fields.

Read a denial’s manifest and permissions from `error.fields`, both on the caught `PermissionDeniedError` and in Registration diagnostics. For a custom Error, put the text fields it publishes under its own `[RecordedFailure.fields]` data property. `RecordedFailure.capture(error)` snapshots strings and string array elements from that record, including when the error is nested.

If reading a foreign error throws, its diagnostic node is recorded as `UnreadableError`. The command delivers its original failure and the readable parent and sibling errors remain available.

`details.outcome` distinguishes rejected, restored and quarantined execution. Promise resolution communicates success; `ApplyResult` returns only the state revision and affected installations, without a constant success field. `ErrorSnapshot` holds serializable data. Construct a `RecordedFailure` when a throwable record is needed. Argument and protocol misuse can throw TypeError. Cancellation follows the owning AbortSignal and is not a successful commit.

Command errors retain their complete validation issues. The diagnostic capture copies the issues and their paths within its budget. Finite numeric keys stay numeric. Other numbers and symbols become text. For example, `[{ key: "port" }, 2]` becomes `["port", 2]`.

Native errors from other realms and both branches of a suppression are captured. Each distinct error is expanded once. Later occurrences, including cycles, carry its name, message, optional code and `repeated: true`. The whole capture shares 256 entries and 65,536 UTF-16 code units of application text. Error nodes, list items and custom field keys each consume an entry. If any data is omitted for size, the root carries `truncated: true`. The original command rejection retains its complete data.

The `error` and `suppressed` fields of `ErrorSnapshot` are either both present or both absent. After checking `snapshot.error !== undefined`, both branches can be read as `ErrorSnapshot` values. If the original error provides only one field, diagnostics do not interpret it as a suppression relationship.

Contribution IDs describe the committed collection snapshot, not guaranteed availability at the moment of borrowing. While an existing contribution update awaits batch publication, `view.get()` can still contain its ID and `view.use()` rejects with `CONTRIBUTION_UNAVAILABLE`. Reread and borrow after a publication notification from `view.subscribe()`; pending publication does not mean permanent removal and does not justify a busy retry loop. A closed owner can also reject borrowing with `LIFETIME_DISPOSED`; handle that according to the owning Lifetime or Host's shutdown state.

Read `host.diagnostics.get().error?.errors` for the failures reported during a quarantine. Each additional failure is appended to that list, including its own nested causes. Earlier snapshots keep their original list and entries. The list shares the diagnostic capture budget across updates.

| Code | Meaning and response |
| --- | --- |
| `ACTIVATION_FAILED` | Activation execution failed; inspect cause and the structured Core outcome. |
| `ACTIVATION_STALE` | An Installation scheduled for reuse changed during loading. Activate again to load its module. |
| `API_INCOMPATIBLE` | The Artifact requires an incompatible application API range. |
| `ARTIFACT_DUPLICATE` | The name and revision already exist; use a genuinely new delivery identity. |
| `ARTIFACT_IDENTITY` | The loaded Plugin identity differs from the Manifest, or Platform cannot identify the committed Artifact for an indirect restart. |
| `ARTIFACT_UNAVAILABLE` | The Artifact is unavailable in this Catalog. |
| `CHANGE_CONFLICT` | A change contains conflicting declaration intent. |
| `CHANGE_CONSUMED` | The ChangeSet has already been planned; stage another ChangeSet. |
| `CHANGE_FOREIGN` | The ChangeSet belongs to another Host. |
| `CONFIGURATION_INVALID` | Standard Schema validation failed; inspect issues and correct the input. |
| `CONTRACT_CONFLICT` | The same Contract ID was used for incompatible contract kinds. |
| `CONTRIBUTION_UNAVAILABLE` | The contribution has not been published, an update awaits batch publication, or it was withdrawn. Reread the available collection after a publication notification before borrowing again. |
| `EVENT_BEFORE_COMMIT` | Candidate setup cannot emit externally before commit. |
| `GROUP_CONFLICT` | Group identity or declarations conflict. |
| `GROUP_FOREIGN` | The Group handle belongs to another Host. |
| `GROUP_UNCOMMITTED` | A change removes, extends or installs into a Group handle that is not committed in the resulting state. |
| `HOST_BUSY` | A transition or affected foreground borrow is active; wait, then reuse an unconsumed Plan only if its baseline still matches. |
| `HOST_QUARANTINED` | The entire Host is permanently unavailable; inspect status, error and unresolved, then follow the [quarantine procedure](../guide/transactions.md#quarantine). |
| `INSTALLATION_CONFLICT` | Installation identity or declarations conflict. |
| `INSTALLATION_FOREIGN` | The Installation handle belongs to another Host. |
| `INSTALLATION_UNCOMMITTED` | A change updates or removes an Installation handle that is not committed, whether it was removed or is still pending in another change. |
| `LIFETIME_DISPOSED` | The owner is closed to new resources or work. |
| `MANIFEST_INVALID` | The delivery declaration violates the Manifest protocol. |
| `MODULE_INVALID` | The module does not expose a valid Plugin declaration. |
| `MODULE_LOAD_FAILED` | Loader failed; inspect cause and the input Reference. |
| `PERMISSION_DENIED` | Admission denied permissions; inspect denied and the current policy. |
| `PLAN_CONSUMED` | The Plan has already been consumed; issue another Plan. |
| `PLAN_FOREIGN` | The Plan was not issued by this Host. |
| `PLAN_STALE` | The Plan baseline is stale; plan again. |
| `PLATFORM_BUSY` | A final activation or release is executing; request a new Platform mutation after it returns. |
| `PLATFORM_UNAVAILABLE` | Platform or Catalog is unavailable, or its destination is lost: the Host is quarantined or the Platform Group was removed. |
| `PROVIDES_INVALID` | The setup result is unreadable, has an invalid shape or differs from the declared Service aliases. Read `details.installation` to identify the failing Installation; `cause` preserves the original error thrown while capturing the output. |
| `REGISTRATION_CYCLE` | Selected delivery dependencies contain a cycle. |
| `REGISTRATION_DEPENDENCY_INACTIVE` | A required delivery dependency has no activatable selection. |
| `REGISTRATION_DEPENDENCY_INCOMPATIBLE` | A selected dependency version does not satisfy its Manifest range. |
| `REGISTRATION_DEPENDENCY_MISSING` | A Manifest delivery dependency is missing. |
| `REGISTRATION_FOREIGN` | The Registration handle belongs to another Platform. |
| `REGISTRATION_UNAVAILABLE` | The Registration is no longer selected in this Platform. |
| `SELECTION_SUPERSEDED` | Selection changed while awaiting work; old results cannot overwrite it. |
| `SERVICE_CONFLICT` | The assembly contains conflicting providers for a Service. |
| `SERVICE_CYCLE` | Required Service bindings form a cycle. |
| `SERVICE_MISSING` | A required Service provider is missing. |
| `SERVICE_UNAVAILABLE` | No committed Service generation is available for borrowing. |
| `SHUTDOWN_TIMEOUT` | Shutdown waiting timed out; underlying obligations may still exist. |
| `TRANSITION_FAILED` | A transition failed; inspect details.outcome and cause for the recovery result. |
