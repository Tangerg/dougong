# Dougong 0.18.0

Upgrade all Dougong packages your application uses to 0.18.0 together. This release fixes resource release around contribution leases, cancellation and asynchronous tasks, and reduces overhead in planning, diagnostics, contribution publication and Catalog enumeration.

## Upgrade from 0.17.0

- Reading `ContributionLease.value` after returning the lease now throws `LIFETIME_DISPOSED`. Access a contribution only while its lease is active; borrow again through the contribution view when you need it later. Returning a lease releases its reference to the contribution value. [Core API](./core-api.md)
- Tasks returned by custom Reactive schedulers must provide a valid PromiseLike completion receipt. A missing receipt or a plain value makes observation construction fail and releases the acquired task, subscription and child owner. An observation also closes when its task ends before dispatching the callback. Await asynchronous disposal of the observation handle to receive cleanup results. [Reactive and observation](../guide/reactive.md)

## Fixes and improvements

- Core notifies retained readers after lease release triggers a nested publication and drops executable declarations on quarantine. Child Lifetimes and diagnostic caches also release retired owners.
- Cancellation preserves independent failures, and a preparation failure without an explicit reason broadcasts the same reason throughout the operation. Framework-created cancellation reasons no longer retain retired owners through their stacks. `dougong/advanced` adds `freezeAbortReason` for adapters that need the same cancellation-reason semantics. [Core API](./core-api.md)
- Synchronous boundaries and task observation use the actual settlement of native Promises, including cross-realm Promises; a structural thenable's `then` method is read once. Malformed configuration validator results are rejected, and Manifest read failures preserve their original `cause`.
- Core reuses unchanged Lifetime diagnostic subtrees and Installation entries, publishes only changed contributions, and plans Group edits against the committed installation graph. Reactive checks dependency graphs iteratively. Platform enumerates only available Artifacts, preserving insertion order.

After upgrading, run your application's type checks and integration tests.

[Full changes since 0.17.0](https://github.com/Tangerg/dougong/compare/v0.17.0...v0.18.0) · [中文发布说明](../../reference/release-0.18.0.md)
