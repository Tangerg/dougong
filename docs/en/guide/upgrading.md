# Upgrading

Upgrade the Dougong packages your application uses together, then run your application's type checks and integration tests.

## Unreleased

Move subscriptions, `bridge` and `observe` calls out of `computed` and give them an explicit owner. Starting them during calculation throws a `TypeError`.

Writes inside `batch` or a subscriber take effect at the end of the batch or delivery round. To use the new value inside the callback, compute it in a local variable before writing. Subscribers added before commit see the final change. Use events to record every action.

Use `const [count, setCount] = signal(0)` and call `setCount(1)` in place of `count.set(1)`. Sources, computed values and bridges all expose a read-only `Signal<T>`. Remove `ReadonlySignal<T>` imports and pass `count` directly wherever a `computed(() => count.get())` wrapper only hid the writer.

When you return to a previous Artifact and an install or update is needed, Platform requests `load` admission again and calls the loader. Allow repeated loads of the same revision.

Rebuild plugins and contract packages together. Read an optional requirement’s ID as `requirement.id` in place of `requirement.service.id`. Keep using `optional(TOKEN)` to declare it.

`computed.subscribe` now checks the derived result at delivery. To track input changes that produce the same result, subscribe to the input. See [Signals](./reactive.md#signals).

## Released versions

| Released version | Upgrading from the preceding release |
| --- | --- |
| 0.21.0 | Standalone contract imports, synchronous Service borrowing and retained rows with `entry` and `value`. [Release notes and migration](../reference/release-0.21.0.md) |
| 0.20.0 | Configuration validation follows edit order, contribution readers and observers release resources on failure, and Platform reuses membership lists. [Release notes and migration](../reference/release-0.20.0.md) |

Use the archived upgrade index to open the original release notes and migration instructions. [Earlier upgrade documentation](https://github.com/Tangerg/dougong/blob/v0.19.0/docs/en/guide/upgrading.md) · [All source tags](https://github.com/Tangerg/dougong/tags)
