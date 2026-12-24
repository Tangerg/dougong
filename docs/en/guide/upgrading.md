# Upgrading

Upgrade all Dougong packages of an application to the same version, and then run its type checks and tests.

## From 0.26

| Before | Now |
| --- | --- |
| An `origin` can be anything that `structuredClone` can copy | It can only contain [primitives, arrays and plain objects](./transactions.md). Declare its type with `type`, because TypeScript does not accept an `interface` as `PlainData` |
| To approve a delivery, the build to be installed is looked up in `platform.diagnostics` | It is the `origin` of the change, see [approving by effect](./platform.md#approval) |
| The source of a `bridge` is read when a value is calculated | It is read when it announces a change |

## From earlier versions

Upgrade to 0.26 first, following [the guide of 0.26.0](https://github.com/Tangerg/dougong/blob/v0.26.0/docs/en/guide/upgrading.md).
