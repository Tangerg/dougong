# 升级指南

将应用使用的 Dougong 包一起升级到同一版本，再运行应用的类型检查和集成测试。

## 0.23.0 之后（尚未发布）

本站跟随 `main`。如果应用仍使用 0.23.0，请查阅 [0.23.0 的文档](https://github.com/Tangerg/dougong/tree/v0.23.0/docs)。切换到当前源码时，检查以下调用。

- 删除从 Core 或 Reactive 导入的 `disposeSymbol`、`asyncDisposeSymbol`，直接使用 `Symbol.dispose`、`Symbol.asyncDispose`。把 Core 的 `isError(value)` 改为 `Error.isError(value)`。先核对[运行环境](./getting-started.md#运行环境)，应用直接调用后者时，TypeScript 5.9 的 `lib` 还需包含 `ESNext.Error`。
- 展开或序列化 Installation 只会得到身份字段。实时状态与来源请直接读 `installation.status` 和 `installation.origin`。要保存某次提交的读数，请从 `host.diagnostics.get().installations` 取出对应快照。
- 用同一份 Core 的 [`createCancellation()`](../reference/core-api.md#errors) 创建命令信号。应用自己排队交付任务时，提交到 `SerialQueue.run` 的同时传入 [`platform.sessionSignal()`](../reference/platform.md)，避免排队的任务跨越会话。
- 将可释放资源交给 Lifetime。自定义校验器应按 [Standard Schema 的结果格式](./writing-plugins.md#configuration) 返回问题，格式错误会以 `TypeError` 拒绝规划。
- 在各自的 `setup` 中登记清理。若一个插件同步触发调用方取消，[同层尚未进入的 setup](./transactions.md#execution) 不会执行。

## 已发布版本

| 已发布版本 | 从上一版升级 |
| --- | --- |
| 0.23.0 | 同一轮先投递源通知，再投递派生通知。[发布说明与迁移](../reference/release-0.23.0.md) |
| 0.22.0 | 读写分离的信号、显式取消和应用调度的期限。[发布说明与迁移](../reference/release-0.22.0.md) |

早期发布说明和迁移步骤可从归档索引逐项打开。[早期升级文档](https://github.com/Tangerg/dougong/blob/v0.22.0/docs/guide/upgrading.md) · [所有源码标签](https://github.com/Tangerg/dougong/tags)
