# Upgrading

Upgrade all Dougong packages of an application to the same version, and then run its type checks and tests.

## From 0.27

| Before | Now |
| --- | --- |
| The `configuration` is read from an `Edit` | Call its `copyConfiguration()`, which returns a new copy every time |

## From earlier versions

Upgrade to 0.27 first, following [the guide of 0.27.0](https://github.com/Tangerg/dougong/blob/v0.27.0/docs/en/guide/upgrading.md).
