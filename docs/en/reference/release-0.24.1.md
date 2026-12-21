# Dougong 0.24.1

Upgrade the Dougong packages you use together to 0.24.1. Applications on 0.24.0 can keep their current code and runtime.

## Submitting work after a refused disposal

Core rejects removal with `HOST_BUSY` while a Service is borrowed. The [Platform](./platform.md) now finishes the disposal attempt before reporting `active`. A diagnostics subscriber can call `platform.activate(target)` from the first notification of the new session. The old session signal stays cancelled. Wait for the borrow to end before retrying disposal.

## Event activation

Repeated previews and activations by event name reuse matches in registration order. Adding, reselecting or removing a Registration invalidates the affected matches. An activation with no selections or removals still validates the dependency graph without making diagnostics subscribers reread the snapshot.

[Full changes since 0.24.0](https://github.com/Tangerg/dougong/compare/v0.24.0...v0.24.1) · [中文发布说明](../../reference/release-0.24.1.md)
