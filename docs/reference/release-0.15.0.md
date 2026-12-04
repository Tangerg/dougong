# Dougong 0.15.0

应用使用的 `dougong`、`@dougongjs/platform` 和 `@dougongjs/reactive` 应一起升级。

## 从 0.14.0 升级

将 `HostOptions.logger` 的四个方法改为一个同步的 `HostOptions.log(record)` 回调。用 `record.level` 分派日志，读取 `record.message`，并保留应用传入的 `record.details`。插件日志的 `record.instance` 标识原来的实例，内核日志省略这个字段。插件作者继续通过 `context.logger` 写日志。

处置子生命周期会立即撤回它的贡献。等待处置完成时，Dougong 会先等现有借用者归还，再完成清理。贡献撤回后，读取方应释放保留的值。

使用 `lifetime.track(start)` 可在准入时登记外部操作，并保留原始 Promise 及其回执、重试方法。多个同步读取者可使用 `retainContributions(view, select, onChange)` 按选择顺序保留贡献，直到来源发生变化或句柄被释放。[Core API](https://github.com/Tangerg/dougong/blob/v0.15.0/docs/reference/core-api.md)

[与 0.14.0 的差异](https://github.com/Tangerg/dougong/compare/v0.14.0...v0.15.0) · [English release notes](../en/reference/release-0.15.0.md)
