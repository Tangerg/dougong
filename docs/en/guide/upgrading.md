# Upgrading

Upgrade all Dougong packages of an application to the same version, and then run its type checks and tests.

## From 0.25

| Before | Now |
| --- | --- |
| What a listener writes to a signal takes effect at once | It takes effect after all listeners of this round have run, see [writing in a listener](./reactive.md#writing) |
| When the callback of `use` returns an awaitable object that is not a Promise, `use` returns it unchanged | It returns a Promise of it, and the Service stays borrowed until that settles |
| Declarations and manifests follow later changes of the objects they came from | They are recorded in `install`, `replace` and `select` |
| Prereleases match no ordinary version range, not even `*` | A range also contains the prereleases in it, see [Artifact](./platform.md#artifact) |
| `platform` of an `ArtifactOrigin` | Removed. The id of an Installation begins with the `id` of its Platform |

## From earlier versions

Upgrade to 0.25 first, following [the guide of 0.25.0](https://github.com/Tangerg/dougong/blob/v0.25.0/docs/en/guide/upgrading.md).
