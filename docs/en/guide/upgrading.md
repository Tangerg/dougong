# Upgrading

Upgrade the Dougong packages your application uses together, then run your application's type checks and integration tests.

## After 0.22.0 (unreleased)

Within a round all source notifications precede derived notifications. A source subscriber can still withdraw pending callbacks, but observed computations have already settled. If one operation needs several values, read them together in a single [computed signal](./reactive.md). Keep side effects in its subscriber.

## Released versions

| Released version | Upgrading from the preceding release |
| --- | --- |
| 0.22.0 | Read-only signals, explicit cancellation and application-owned deadlines. [Release notes and migration](../reference/release-0.22.0.md) |
| 0.21.0 | Standalone contract imports, synchronous Service borrowing and retained rows with `entry` and `value`. [Release notes and migration](../reference/release-0.21.0.md) |

Use the archived upgrade index to open the original release notes and migration instructions. [Earlier upgrade documentation](https://github.com/Tangerg/dougong/blob/v0.21.0/docs/en/guide/upgrading.md) · [All source tags](https://github.com/Tangerg/dougong/tags)
