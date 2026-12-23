# Upgrading

Upgrade the Dougong packages your application uses together, then run your application's type checks and integration tests.

## Unreleased

The main branch contains these breaking changes.

- `host.diagnostics` changes only with commits, status and recorded failures. Read the resources each Instance holds from `host.instances`:
  - Replace `host.diagnostics.get().installations[n].lifetime` with the `lifetime` of the matching `installation` in `host.instances.get()`.
  - Replace `host.diagnostics.get().unresolved` with `host.instances.get()`. After quarantine, the Instances still listed are the ones not fully released.
  - Subscribe to `host.instances` to observe tasks, borrows or late cleanup.
- `platform.diagnostics.get().registrations` is now an array like the Host snapshot instead of a record keyed by name. Look a row up with `find`, or read `registration.snapshot` when you hold the Registration.
- A setup starts as soon as its own providers are ready instead of waiting for unrelated setups in the same batch. `bindings`, `candidates` and `stopOrder` in `plan.report`, and the contributions published by one start, now follow declaration order; only providers move ahead of their consumers.
- Each failure is delivered once. A command's rejection carries every failure that occurs while it runs, and `onError` no longer receives them as well.
  - After quarantine, `error.cause.errors` and `host.diagnostics.get().error.errors` hold one entry per failure instead of nesting them by Lifetime.
  - A setup that fails after the quarantine report also reaches `onError` as `HOST_QUARANTINED`, with the original error as `cause`.
  - `details.phase` is never `publish` any more.
- `shutdownDeadline` bounds one wait instead of every Lifetime. Child Lifetimes that leave with their Instance share its deadline, so one hang produces a single `SHUTDOWN_TIMEOUT`.
- Every entry of `LifetimeSnapshot.unresolved` has a numeric `id`, including `shutdown`, and entries follow the order in which they failed.
- The listeners and contributions of one Instance are published in registration order. Registrations of the root Lifetime no longer come before those of its children.
- `observe` moves from `@dougongjs/reactive` to `dougong`. Its first argument must be a Core Lifetime; a hand-made `{ child, defer, spawn }` is no longer accepted. [Usage](./lifetime.md#observe)
  - Replace a custom owner with `context.lifetime`. The callback receives the child Lifetime of the current value. Pass it as the last argument of contributions and listeners that belong to that value, for example `contributions.add(point, key, value, lifetime)`.
  - The type parameters of `Observer` are now `Observer<T, Result>`. `ObservationOwner`, `ObservationTask`, `BridgeOwner` and the `CancellationSignal` exported by Reactive are gone.
  - While a sealed plugin waits for its consumers to exit, a change of the source no longer releases the current resources early.
- `bridge(owner, source)` becomes `bridge(source)` and returns a signal with a standard disposal method. Write `lifetime.use(bridge(source))` to give it to a Lifetime.
- Pass the return value of `createHost` as the `host` option of `createPlatform`. The Platform no longer checks the diagnostic subscription returned by a wrapped Host.
- An activation checks only the dependency closure of its targets and the installed Registrations that depend on what it updates or removes:
  - Dependency problems elsewhere no longer block it, and an event nobody declares always resolves to `undefined`. Activate a consumer whose dependency is missing to bring the dependency back.
  - `ActivationPreview.blockers` lists the problems of the dependency closure first, then those of installed consumers.
- `dougong/advanced` no longer exports `synchronousValues`. Use `for…of` or spread syntax. `walkDependencies` reads all dependencies of a node when it enters the node.

## Released versions

| Released version | Upgrading from the preceding release |
| --- | --- |
| 0.24.1 | Faster repeated event matching and immediate activation after a refused disposal. [Release notes](../reference/release-0.24.1.md) |
| 0.24.0 | Native disposal, cancellation signals and contribution views. [Release notes and migration](../reference/release-0.24.0.md) |

Use the archived upgrade index to open the original release notes and migration instructions. [Earlier upgrade documentation](https://github.com/Tangerg/dougong/blob/v0.24.0/docs/en/guide/upgrading.md) · [All source tags](https://github.com/Tangerg/dougong/tags)
