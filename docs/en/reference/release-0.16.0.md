# Dougong 0.16.0

0.16.0 uses the same commit path for initial installations and later changes. It also changes how applications read asynchronous results. Applications upgrading from 0.15.0 need to update their calls. [Step-by-step migration guide](../guide/migrating-to-0.16.md)

- Core commits installations through `host.plan` and `host.apply`. Use `change.configure` to edit configuration and `change.replace` to replace a plugin.
- `host.use` returns the borrow callback's result directly. `lifetime.acquire` returns the resource itself. Within one copy of Core, only one Lifetime can own an external resource at a time.
- Platform accepts `load` and `authorize` functions for loading and permission policy. Use `activate(event)` to activate plugins and `activate([], { remove })` to remove registrations.
- Reactive's `bridge` and `observe` bind source operations when they connect. Dispose the connection and reconnect to switch sources. Use the global TypeScript `Disposable` and `AsyncDisposable` types.

[Full changes since 0.15.0](https://github.com/Tangerg/dougong/compare/v0.15.0...v0.16.0) · [中文发布说明](../../reference/release-0.16.0.md)
