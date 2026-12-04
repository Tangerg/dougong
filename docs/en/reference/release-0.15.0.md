# Dougong 0.15.0

Upgrade `dougong`, `@dougongjs/platform` and `@dougongjs/reactive` together when your application uses them.

## Upgrade from 0.14.0

Replace the four methods on `HostOptions.logger` with one synchronous `HostOptions.log(record)` callback. Route on `record.level`, use `record.message` and keep `record.details` as application data. Plugin records identify the original instance in `record.instance`. Core records omit that field. Plugin authors continue to write to `context.logger`.

Disposing a child lifetime withdraws its contributions immediately. Await disposal to join the existing borrowers and finish cleanup. Release retained values when their source withdraws them.

Use `lifetime.track(start)` to register external work at admission and keep its original Promise, including receipt and retry methods. For multiple synchronous readers, `retainContributions(view, select, onChange)` retains the selected contributions in order until the source changes or the handle is disposed. [Core API](https://github.com/Tangerg/dougong/blob/v0.15.0/docs/en/reference/core-api.md)

[Changes since 0.14.0](https://github.com/Tangerg/dougong/compare/v0.14.0...v0.15.0) · [中文发布说明](../../reference/release-0.15.0.md)
