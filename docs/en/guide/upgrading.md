# Upgrading

Upgrade the Dougong packages your application uses together, then run your application's type checks and integration tests.

## After 0.23.0 (unreleased)

This site tracks `main`. If your application still uses 0.23.0, see the [0.23.0 documentation](https://github.com/Tangerg/dougong/tree/v0.23.0/docs/en). Check these calls when switching to the current source.

- Remove the `disposeSymbol` and `asyncDisposeSymbol` imports from Core or Reactive. Use `Symbol.dispose` and `Symbol.asyncDispose` directly. Replace Core's `isError(value)` with `Error.isError(value)`. Check the [runtime requirements](./getting-started.md#runtime-requirements) first. With TypeScript 5.9, include `ESNext.Error` in `lib` if you call `Error.isError` directly.
- Spreading or serializing an Installation gives you only its identity fields. Read `installation.status` and `installation.origin` directly for live values. To save a point-in-time view, take the corresponding snapshot from `host.diagnostics.get().installations`.
- Create command signals with [`createCancellation()`](../reference/core-api.md#errors) from the same copy of Core. If you queue delivery work yourself, pass [`platform.sessionSignal()`](../reference/platform.md) to `SerialQueue.run` at submission so queued work expires with the session.
- Give disposable resources to a Lifetime. Custom validators must return issues in the [Standard Schema result format](./writing-plugins.md#configuration). Malformed results now reject planning with a `TypeError`.
- Register cleanup in each plugin's own `setup`. If one plugin synchronously triggers caller cancellation, [setups in the same layer](./transactions.md#execution) that have yet to start will never run for that attempt.

## Released versions

| Released version | Upgrading from the preceding release |
| --- | --- |
| 0.23.0 | Source subscribers run before derived subscribers in each round. [Release notes and migration](../reference/release-0.23.0.md) |
| 0.22.0 | Read-only signals, explicit cancellation and application-owned deadlines. [Release notes and migration](../reference/release-0.22.0.md) |

Use the archived upgrade index to open the original release notes and migration instructions. [Earlier upgrade documentation](https://github.com/Tangerg/dougong/blob/v0.22.0/docs/en/guide/upgrading.md) · [All source tags](https://github.com/Tangerg/dougong/tags)
