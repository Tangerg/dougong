# Dougong 0.24.0

Upgrade the Dougong packages you use together. Version 0.24.0 changes runtime requirements and several public APIs. Run your application’s type checks and integration tests after upgrading.

## Migrating from 0.23.0

- Remove the `disposeSymbol` and `asyncDisposeSymbol` imports from Core or Reactive. Use `Symbol.dispose` and `Symbol.asyncDispose` directly. Replace Core's `isError(value)` with `Error.isError(value)`. Check the [runtime requirements](../guide/getting-started.md#runtime-requirements) first. With TypeScript 5.9, include `ESNext.Error` in `lib` if you call `Error.isError` directly.
- Spreading or serializing an Installation gives you only its identity fields. Read `installation.status` and `installation.origin` directly for live values. To save a point-in-time view, take the corresponding snapshot from `host.diagnostics.get().installations`.
- Create command signals with [`createCancellation()`](./core-api.md#errors) from the same copy of Core. If you queue delivery work yourself, pass [`platform.sessionSignal()`](./platform.md) to `SerialQueue.run` at submission so queued work expires with the session.
- Give disposable resources to a Lifetime. Custom validators must return issues in the [Standard Schema result format](../guide/writing-plugins.md#configuration). Malformed results now reject planning with a `TypeError`.
- Register cleanup in each plugin's own `setup`. If one plugin synchronously triggers caller cancellation, [setups in the same layer](../guide/transactions.md#execution) that have yet to start will never run for that attempt.
- Pass an explicit empty list to `memoryLoader([])`. The loader expects a synchronous iterable.
- Supply both synchronous callbacks to `retainContributions(view, select, onChange)`. Keep the view returned by `host.contributions(point)` for repeated reads. Compare snapshots and entries from `get()` to detect changes. Separate calls may return different view handles.

## Runtime changes

Platform can reuse dependency checks when a revision keeps the same dependency graph. Lifetimes allocate collections as work arrives. Looking up an empty extension point no longer keeps a store alive for the lifetime of the Host.

[Full changes since 0.23.0](https://github.com/Tangerg/dougong/compare/v0.23.0...v0.24.0) · [中文发布说明](../../reference/release-0.24.0.md)
