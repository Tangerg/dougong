# Dougong 0.14.0 Release Notes

0.14.0 adds synchronous contribution leases and caller-owned managed work, and makes
Core scopes and Platform operations standalone functions. Change and delivery failures
now carry one precise error code each. It contains breaking changes from 0.13.0; read
the [migration guide](../guide/migrating-to-0.14.md) before upgrading.

## Packages

`dougong`, `@dougongjs/platform` and `@dougongjs/reactive` are released together at 0.14.0.

```sh
pnpm add dougong@0.14.0
```

## Breaking changes

- The plain-record capture primitive in `dougong/advanced` is now `capturePlainRecord`,
  named like the other `capture*` primitives that read untrusted input once and return
  frozen data. Its arguments and result are unchanged.
- Changes that use Installation or Group handles not committed in the resulting state
  report `INSTALLATION_UNCOMMITTED` and `GROUP_UNCOMMITTED`. These replace the former
  removed-handle codes and also cover handles still pending in another ChangeSet.
  `GROUP_MISSING` now reports only initial declarations that reference an undeclared
  Group id.
- A planned ChangeSet rejects staging and planning again with the new `CHANGE_CONSUMED`
  code. It previously threw a `TypeError` or reported `CHANGE_FOREIGN`.
- A Registration handle from another Platform reports the new `REGISTRATION_FOREIGN` code
  instead of a `TypeError`. `REGISTRATION_UNAVAILABLE` now means only that the
  Registration is no longer selected in this Platform.
- Removing the Platform Group while a load waits reports `PLATFORM_UNAVAILABLE`, the same
  code as a quarantined Host: in both cases the Platform has permanently lost its destination.
- `PlatformOptions.host` must provide `group`. Platform no longer reads `installation`
  from the Host.

## New capabilities

- `ContributionView.retain(id)` returns a frozen `ContributionLease` with `value` and
  `[Symbol.dispose]`. Readers that must hold a value across synchronous renders no
  longer reach around `use`. A lease keeps its owner busy exactly like an unfinished
  `use`, so affected Host transitions reject with `HOST_BUSY`. `lifetime.use` cannot
  adopt a lease.
- `LifetimeContext.run(task, signal?)` runs owned work whose failure belongs to its
  caller. Shutdown or the caller's signal cancels it, shutdown joins it, and only the
  returned Promise rejects. Admission failures reject too. Code that combined a caller
  signal with `lifetime.signal` by hand can pass the caller signal directly.
- `context.events`, `context.contributions` and every Platform operation are standalone
  functions, like the Host and Catalog operations and `context.lifetime`. Callers may
  destructure them or pass them to another function.
- `dougong/advanced` exports `isTrimmedText`, the identity rule that Core and Platform
  share.

## Fixes and internal cleanup

- The Instance revokes `context.logger` as an ordinary cleanup instead of claiming it as
  a resource through the `ResourceAuthority`. Like the event and contribution scopes, it
  is a Core-owned scope, not a resource.
- `emit` validates its Event token before rejecting candidate emission, so a mistaken
  Contract reports a `TypeError` in every phase.
- `MemoryLoader` captures the map's iterator once and rejects objects lacking the
  `ReadonlyMap` methods.
- Shared low-level primitives moved from `src/internal` to `src/primitives`. ChangeSet,
  planner, Engine and Lifetime internals give each fact one owner, replacing duplicated
  state, pass-through wrappers and literal phase strings.

## Verification

The release script runs the complete `pnpm check` gate at the target version: generated
files, types, lint, formatting, tests and per-package coverage, unused-code analysis,
dependency and architecture boundaries, builds, public APIs, packed consumers in Node and
three real browsers, and bilingual documentation. Publication verifies the same
consumer-tested archives before and after upload.

Full changes: [v0.13.0…v0.14.0](https://github.com/Tangerg/dougong/compare/v0.13.0...v0.14.0).
