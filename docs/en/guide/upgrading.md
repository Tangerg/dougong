# Upgrading

Upgrade all Dougong packages of an application to the same version, and then run its type checks and tests.

## From 0.28

| Before | Now |
| --- | --- |
| An `Edit` is written by hand, or copied and changed | Call `install`, `replace`, `configure` or `remove`. Any other object is refused with a `TypeError` |
| A configuration contains shared memory, or an object of the platform such as a `Blob` or a `CryptoKey` | It throws a `DataCloneError`. Pass it as a Service |
| `requires`, `provides` or the `dependencies` of a manifest are an array, a `Map` or an instance of a class | Use a plain object. Anything else is refused with `PLUGIN_INVALID` or `MANIFEST_INVALID` |
| A stopped plugin can still register listeners and contributions with the Lifetime of another plugin, but they have no effect | This throws `LIFETIME_DISPOSED` |

## From earlier versions

Upgrade to 0.28 first, following [the guide of 0.28.0](https://github.com/Tangerg/dougong/blob/v0.28.0/docs/en/guide/upgrading.md).
