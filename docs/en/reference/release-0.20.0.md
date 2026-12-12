# Dougong 0.20.0

Upgrade the Dougong packages your application uses to 0.20.0 together. Public entry points are unchanged. This release fixes resource leaks when reading a contribution or unregistering an observer fails. It also reduces the cost of configuration changes and membership queries.

## Upgrade from 0.19.0

- Configuration-only plans reuse committed service bindings. A running Host still restarts affected instances. Configuration validators run in edit order, so check tests that depend on which error appears first. [Transactions](../guide/transactions.md)
- `retainContributions` takes ownership of each lease before reading `value` and releases it if the read fails. The selector controls display order. Retained leases are released in acquisition order. [Core API](./core-api.md)
- Event, contribution and logging methods no longer count towards `cleanups`. Logging remains available during cleanup, even after a wait times out. Once shutdown settles, saved logging methods throw `LIFETIME_DISPOSED` even if child cleanup failed. [Lifetime](../guide/lifetime.md)
- `platform.catalog.list()` and `platform.registrations()` return the same frozen arrays while membership stays the same. Selecting a new Artifact under the same name updates the existing Registration. Save diagnostic snapshots to compare historical states. [Platform](../guide/platform.md)
- Closing an observation early releases local subscriptions and child resources even if unregistering with the owner fails. For independent failures, inspect `AggregateError.errors` for the local error first. If the owner propagates the same error, it is reported once. [Reactive](../guide/reactive.md)

After upgrading, run your application's type checks and integration tests.

[Full changes since 0.19.0](https://github.com/Tangerg/dougong/compare/v0.19.0...v0.20.0) · [中文发布说明](../../reference/release-0.20.0.md)
