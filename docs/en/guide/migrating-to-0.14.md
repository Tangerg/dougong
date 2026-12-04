# Migrating from 0.13 to 0.14.0

Upgrade the `dougong`, `@dougongjs/platform` and `@dougongjs/reactive` packages used by your application to 0.14.0 together, then run application type checks and integration tests. The [release notes](../reference/release-0.14.0.md) describe the full scope. Plugin declarations, Host commands and Lifetime registration need no changes.

## Rename the record capture primitive

The plain-record capture primitive in `dougong/advanced` is now `capturePlainRecord`. Type checking reports the old import; the arguments, options and result are unchanged.

```ts
import { capturePlainRecord, recordFields } from "dougong/advanced";

const fields = recordFields<AdapterOptions>()("name", "timeout");
const options = capturePlainRecord(input, "Adapter options", { fields });
```

If an adapter kept its own non-empty trimmed-string check for identities, use `isTrimmedText` from `dougong/advanced` so it follows the same rule as Core and Platform.

## Update error-code handling

Code that branches on `DougongError.code` or `PlatformError.code` should update these cases. Core error codes are typed as `string`, so type checking does not find stale comparisons; search for them.

| Situation | 0.13 behavior | 0.14 code |
| --- | --- | --- |
| A change updates or removes an Installation that is not committed: removed, or still pending in another change | Removed-Installation code | `INSTALLATION_UNCOMMITTED` |
| A change removes, extends or installs into a Group that is not committed in the resulting state | Removed-Group code, or `GROUP_MISSING` | `GROUP_UNCOMMITTED` |
| A ChangeSet is staged or planned after it was planned | `TypeError` or `CHANGE_FOREIGN` | `CHANGE_CONSUMED`; stage another ChangeSet |
| A Registration handle belongs to another Platform | `TypeError` | `REGISTRATION_FOREIGN` |
| The Platform Group was removed while a load waited | `REGISTRATION_UNAVAILABLE` | `PLATFORM_UNAVAILABLE`; retire the Platform instead of retrying |

`CHANGE_FOREIGN` identifies a ChangeSet issued by another Host. See [Error codes](https://github.com/Tangerg/dougong/blob/v0.14.0/docs/en/reference/errors.md) for the complete list.

## Check Platform Host doubles

`PlatformOptions.host` must provide `group`; Platform no longer reads `installation` from the Host. A real `Host` already satisfies this. Update test doubles that implemented only the old method set.

## Optional adoption

Readers that held contribution values across synchronous renders by keeping a `use` callback open can call `view.retain(id)` instead. The returned `ContributionLease` exposes `value` and must be disposed when `subscribe` reports a new snapshot and before stopping or changing the Host:

```ts
const lease = view.retain(id);
render(lease.value);
// After the next snapshot, or before stopping or changing the Host:
lease[Symbol.dispose]();
```

Managed work whose failure belongs to its caller can use `lifetime.run(task, signal?)` instead of combining `AbortSignal.any([callerSignal, lifetime.signal])` by hand. The caller's signal cancels only that work; shutdown still cancels and joins it.

```ts
const { value } = await lifetime.run((signal) => fetchRows(query, signal), callerSignal);
```

`context.events`, `context.contributions` and every Platform operation can now be destructured or passed to another function. See [Lifetime and resources](https://github.com/Tangerg/dougong/blob/v0.14.0/docs/en/guide/lifetime.md) and the [Core API](https://github.com/Tangerg/dougong/blob/v0.14.0/docs/en/reference/core-api.md).
