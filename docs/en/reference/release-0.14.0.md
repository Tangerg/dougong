# Dougong 0.14.0

`dougong`, `@dougongjs/platform` and `@dougongjs/reactive` were released together at 0.14.0. Applications upgrading from 0.13.0 should check advanced primitives, error handling and custom Host adapters. [Step-by-step migration](../guide/migrating-to-0.14.md)

- **Contribution leases.** `view.retain(id)` lets synchronous renderers hold a contribution across reads. Release the lease when notified of a change or before changing the Host.
- **Managed tasks.** `lifetime.run(task, signal?)` accepts cancellation from the owner or caller. Shutdown waits for the task and the returned Promise delivers failures to the caller.
- **Standalone operations.** Plugins can pass `context.events` and `context.contributions` operations as callbacks. Platform operations can also be passed directly.
- **Adapters and errors.** The plain-record capture primitive in `dougong/advanced` is named `capturePlainRecord`, and the entry point exports `isTrimmedText`. Error codes distinguish uncommitted installations or groups, a consumed ChangeSet, a foreign Registration and a lost delivery target. Custom Host adapters must expose `group`.

[Full changes since 0.13.0](https://github.com/Tangerg/dougong/compare/v0.13.0...v0.14.0) · [中文发布说明](../../reference/release-0.14.0.md)
