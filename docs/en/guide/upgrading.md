# Upgrading

Upgrade all Dougong packages of an application to the same version, and then run its type checks and tests.

## From 0.30

| Before | Now |
| --- | --- |
| Of two builds of one name in one `platform.select`, the last one is selected | It throws a `TypeError` |

## From 0.29

| Before | Now |
| --- | --- |
| `value` is installed after `assertPlugin(value)` has checked it | Install the declaration that `capturePlugin(value)` returns |
| `lifetime.track(work)` always returns a Promise | Like `use`, it returns or throws synchronously if `work` does. If the Lifetime is closed, it throws `LIFETIME_DISPOSED` at once |
| A listener or a callback of `use` that closes its own child Lifetime right away can `await` the `dispose()` | The child Lifetime always waits for the callback, so the callback can no longer wait for it. Use `lifetime.spawn(() => child.dispose())` |
| An `authorize` that returns `false` lets the plugin pass | The type no longer allows a return value. Throw an error to refuse |
| The type `Borrowed` | `CallbackResult` |

## From earlier versions

Upgrade to 0.29 first, following [the guide of 0.29.0](https://github.com/Tangerg/dougong/blob/v0.29.0/docs/en/guide/upgrading.md).
