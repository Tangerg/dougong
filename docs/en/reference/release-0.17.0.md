# Dougong 0.17.0

Upgrade all Dougong packages your application uses to 0.17.0. Core diagnostics update only the entries affected by a borrow, and Reactive reduces overhead in computed dependency tracking and invalidation.

## Upgrade from 0.16.0

- Identify a Contract by its kind and ID. A Service, Event and ExtensionPoint may share an ID. If your application indexes Contracts of different kinds by ID, include the kind in the key and remove handling for `CONTRACT_CONFLICT`. [Core API](./core-api.md)
- Pass the Host returned by `createHost()` to `createPlatform({ host })`. If you use a custom Host adapter, pass the actual Host to Platform. [Platform specification](./platform.md)
- Replace `VersionedSnapshotView` with `SnapshotView`. Host diagnostics and `SnapshotPublisher.view` provide `get()` and `subscribe()`. Use `host.stateRevision` and `host.status` to track Host execution state. Keep the diagnostics subscription for activity such as borrows. [Core diagnostics](./core-api.md)
- An activation loads its Artifacts concurrently, then issues its `activate` authorization requests concurrently. Make Loaders and Authorizers safe for concurrent calls. An Authorizer that prompts the user one request at a time must serialize its own calls. The first failure ends the activation's remaining waits. [External plugin delivery](../guide/platform.md)

After upgrading, run your application's type checks and integration tests.

[Full changes since 0.16.0](https://github.com/Tangerg/dougong/compare/v0.16.0...v0.17.0) · [中文发布说明](../../reference/release-0.17.0.md)
