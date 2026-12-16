# Dougong 0.21.0

Upgrade the Dougong packages your application uses together. This release changes contract imports and how readers access retained contributions.

## Upgrading from 0.20.1

1. Import `service`, `extensionPoint`, `event`, `optional` and the [contract types](./core-api.md#contracts) from `dougong/contracts`. Keep execution and composition imports at the root. Contract modules can compile with ES2022 types alone. Update the [import map](../guide/getting-started.md#native-browser-modules) for native browser modules.
2. Replace `row.installation` and `row.key` with `row.entry.installation` and `row.entry.key` on retained rows. Custom sources must keep their snapshot stable between publications and return a lease whose `entry` is the exact publication borrowed. Plain `view.get()` still lists entries directly.
3. Read fresh rows after every notification. Reading an expired row's `value` throws `LIFETIME_DISPOSED`. Compare `previous.entry === current.entry` to recognize the same publication. Even for a match, use the new row. See [identifying a publication](../guide/application-code.md#identifying-a-publication) to choose between borrowing the current value and checking for a specific publication.
4. Calling `freezeAbortReason()` from `dougong/advanced` without an argument returns `Readonly<Error>`. Use `isCancellationReason` to classify cancellations.

## Synchronous borrowing

Use `host.useSync(token, callback)` for synchronous Service operations. Both borrow modes share admission checks and foreground accounting. Use `host.use` if the callback can return a Promise. Access is valid only during the borrow. [Core API](./core-api.md)

[Full changes since 0.20.1](https://github.com/Tangerg/dougong/compare/v0.20.1...v0.21.0) · [中文发布说明](../../reference/release-0.21.0.md)
