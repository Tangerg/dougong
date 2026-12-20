# Dougong 0.24.0

将应用使用的 Dougong 包一起升级到 0.24.0。本版调整了运行环境要求和多处公开 API。升级后请运行应用的类型检查和集成测试。

## 从 0.23.0 迁移

- 删除从 Core 或 Reactive 导入的 `disposeSymbol`、`asyncDisposeSymbol`，直接使用 `Symbol.dispose`、`Symbol.asyncDispose`。把 Core 的 `isError(value)` 改为 `Error.isError(value)`。先核对[运行环境](../guide/getting-started.md#运行环境)，应用直接调用后者时，TypeScript 5.9 的 `lib` 还需包含 `ESNext.Error`。
- 展开或序列化 Installation 只会得到身份字段。实时状态与来源请直接读 `installation.status` 和 `installation.origin`。要保存某次提交的读数，请从 `host.diagnostics.get().installations` 取出对应快照。
- 用同一份 Core 的 [`createCancellation()`](./core-api.md#errors) 创建命令信号。应用自己排队交付任务时，提交到 `SerialQueue.run` 的同时传入 [`platform.sessionSignal()`](./platform.md)，避免排队的任务跨越会话。
- 将可释放资源交给 Lifetime。自定义校验器应按 [Standard Schema 的结果格式](../guide/writing-plugins.md#configuration) 返回问题，格式错误会以 `TypeError` 拒绝规划。
- 在各自的 `setup` 中登记清理。若一个插件同步触发调用方取消，[同层尚未进入的 setup](../guide/transactions.md#execution) 不会执行。
- 空加载表请显式传入 `memoryLoader([])`。加载表必须支持同步迭代。
- 调用 `retainContributions(view, select, onChange)` 时传入两个同步回调。反复读取时保留 `host.contributions(point)` 返回的视图。多次调用可能得到不同句柄，请比较 `get()` 返回的快照和条目来判断变化。

## 运行时变化

切换修订时，依赖图未变的 Platform 可以复用依赖检查结果。Lifetime 按实际登记的工作分配集合。查询空扩展点后，Host 不再长期保留空的贡献存储。

[与 0.23.0 的完整差异](https://github.com/Tangerg/dougong/compare/v0.23.0...v0.24.0) · [English release notes](../en/reference/release-0.24.0.md)
