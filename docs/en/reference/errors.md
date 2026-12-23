# Error codes

`DougongError` provides a `code`, immutable `details` and an optional original `cause`. `details.outcome` distinguishes `rejected`, `restored` and `quarantined`; see [`ErrorDetails`](./core-api.md#errors) for the other fields. `ConfigurationValidationError` has the `code` `CONFIGURATION_INVALID` and keeps the complete validation `issues`. `PlatformError` keeps its `PlatformErrorCode` literal type; `PermissionDeniedError` has the `code` `PERMISSION_DENIED`, and `fields.manifestName` and `fields.denied` name the rejected Manifest and permissions. Argument and protocol misuse throws a TypeError.

## Diagnostic records

Diagnostics store bounded data detached from the resource graph as `RecordedFailure`, while direct callers still receive the original exception. `RecordedFailure.capture(error)` produces a serializable `ErrorSnapshot`:

- A custom Error places the text it wants to expose in its `[RecordedFailure.fields]` data property; capture keeps its strings and string arrays.
- Constructing a `ConfigurationValidationError` with a malformed [validation issue](../guide/writing-plugins.md#configuration) throws a `TypeError`. When an external error exposes `issues`, the snapshot keeps only valid entries.
- Native exceptions from other realms and suppressed exceptions are readable; a repeated or cyclic exception records only its name, message, code and `repeated: true`. An exception whose properties throw when read is recorded as `UnreadableError`.
- One capture holds at most 256 entries and 65,536 UTF-16 code units of text; beyond that the root snapshot carries `truncated: true`.
- `error` and `suppressed` are always present or absent together.

Once a Host is quarantined, each failure has its own entry in `host.diagnostics.get().error?.errors`, appended in the order it occurred. The entries share one budget.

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
| `CONTRIBUTION_UNAVAILABLE` | The requested contribution is unpublished, withdrawn or closed to borrows, or the source published again during selection. Check Host health before rereading after publication. |
| `EVENT_BEFORE_COMMIT` | Candidate setup cannot emit externally before commit. |
| `GROUP_CONFLICT` | Group identity or declarations conflict. |
| `GROUP_FOREIGN` | The Group handle belongs to another Host. |
| `GROUP_UNCOMMITTED` | A change removes, extends or installs into a Group handle that is not committed in the resulting state. |
| `HOST_BUSY` | A transition or affected foreground borrow is active; wait, then reuse an unconsumed Plan only if its baseline still matches. |
| `HOST_QUARANTINED` | The entire Host is permanently unavailable; inspect the diagnostic snapshot's `error` and `host.instances`, then follow the [quarantine procedure](../guide/transactions.md#quarantine). |
| `INSTALLATION_CONFLICT` | Installation identity or declarations conflict. |
| `INSTALLATION_FOREIGN` | The Installation handle belongs to another Host. |
| `INSTALLATION_UNCOMMITTED` | A change updates or removes an Installation handle that is not committed, whether it was removed or is still pending in another change. |
| `LIFETIME_DISPOSED` | The owner or view has closed, or a reader accessed `value` on a released lease or expired selection row. See [views after quarantine](../guide/transactions.md#quarantine). |
| `MANIFEST_INVALID` | Validation errors identify the invalid fields. If reading the declaration throws, `cause` contains the original thrown value. |
| `MODULE_INVALID` | The module does not expose a valid Plugin declaration. |
| `MODULE_LOAD_FAILED` | Loader failed; inspect cause and the input Reference. |
| `PERMISSION_DENIED` | Admission denied permissions; inspect denied and the current policy. |
| `PLAN_CONSUMED` | The Plan has already been consumed; issue another Plan. |
| `PLAN_FOREIGN` | The Plan was not issued by this Host. |
| `PLAN_STALE` | The Plan baseline is stale; plan again. |
| `PLATFORM_BUSY` | A final activation or release is executing; request a new Platform mutation after it returns. |
| `PLATFORM_UNAVAILABLE` | Platform or Catalog is unavailable, or its destination is lost: the Host is quarantined or the Platform Group was removed. |
| `PROVIDES_INVALID` | Check `details.installation` for the failing Installation. A Service mismatch names the first undeclared output alias, otherwise the first missing alias. An unreadable or malformed output preserves the capture error in `cause`. If a getter cancels the operation, its cancellation reason still counts as cancellation. An independent output error still fails preparation. |
| `REGISTRATION_CYCLE` | Selected delivery dependencies contain a cycle. |
| `REGISTRATION_DEPENDENCY_INACTIVE` | An installed Registration still depends on the one being removed. Keep the dependency, or remove the consumer with it. |
| `REGISTRATION_DEPENDENCY_INCOMPATIBLE` | A dependency's selected version does not satisfy the Manifest range of its consumer, which may be part of the activation or already installed. |
| `REGISTRATION_DEPENDENCY_MISSING` | A Registration the activation needs does not exist, or the same activation removes it. |
| `REGISTRATION_FOREIGN` | The Registration handle belongs to another Platform. |
| `REGISTRATION_UNAVAILABLE` | The Registration is no longer selected in this Platform. |
| `SELECTION_SUPERSEDED` | Selection changed while awaiting work; old results cannot overwrite it. |
| `SERVICE_CONFLICT` | The assembly contains conflicting providers for a Service. |
| `SERVICE_CYCLE` | Service bindings form a cycle, including optional requirements with a provider. `details.dependencyPath` follows one closed path from providers to consumers. Don't rely on a particular cycle or starting point. |
| `SERVICE_MISSING` | A required Service provider is missing. |
| `SERVICE_UNAVAILABLE` | No committed Service generation is available for borrowing. |
| `SHUTDOWN_TIMEOUT` | Shutdown waiting timed out; underlying obligations may still exist. |
| `TRANSITION_FAILED` | A transition failed; inspect details.outcome and cause for the recovery result. |
