# Dougong 0.14.0 Release Notes

0.14.0 加入同步贡献租约和由调用方承担结果的受管工作，并让 Core 作用域与 Platform 操作成为可独立传递的函数。变更与交付失败各自对应一个精确的错误码。相对 0.13.0 有破坏性变更，升级前请阅读[迁移指南](../guide/migrating-to-0.14.md)。

## 发布包

`dougong`、`@dougongjs/platform` 和 `@dougongjs/reactive` 同步发布为 0.14.0。

```sh
pnpm add dougong@0.14.0
```

## 破坏性变更

- `dougong/advanced` 中捕获纯记录的原语改名为 `capturePlainRecord`，与其他 `capture*` 原语一致：只读取一次不可信输入并返回冻结数据。参数与结果不变。
- 变更引用在结果状态中未提交的 Installation 或 Group 句柄时，报告 `INSTALLATION_UNCOMMITTED` 和 `GROUP_UNCOMMITTED`。它们取代原先表示“句柄已移除”的错误码，并覆盖仍在另一个 ChangeSet 中待定的句柄。`GROUP_MISSING` 只用于初始声明引用了未声明的 Group id。
- 已计划的 ChangeSet 再次暂存或计划时，报告新增的 `CHANGE_CONSUMED`；此前抛出 `TypeError` 或报告 `CHANGE_FOREIGN`。
- 来自其他 Platform 的 Registration 句柄报告新增的 `REGISTRATION_FOREIGN`，不再抛出 `TypeError`。`REGISTRATION_UNAVAILABLE` 只表示该 Registration 已不在本 Platform 的选择中。
- 加载等待期间 Platform Group 被移除时报告 `PLATFORM_UNAVAILABLE`，与 Host 隔离相同：两种情况下 Platform 都永久失去了目的地。
- `PlatformOptions.host` 必须提供 `group`；Platform 不再从 Host 读取 `installation`。

## 新能力

- `ContributionView.retain(id)` 返回冻结的 `ContributionLease`，包含 `value` 与 `[Symbol.dispose]`。需要跨同步渲染持有值的读取方不必再绕过 `use`。租约与未完成的 `use` 一样让所有者保持忙碌，受影响的 Host 变换以 `HOST_BUSY` 拒绝。`lifetime.use` 不能接管租约。
- `LifetimeContext.run(task, signal?)` 运行由调用方承担失败的受管工作。关闭或调用方信号会取消它，关闭会等待它结束；失败只通过返回的 Promise 拒绝，准入失败也一样。原先手动组合调用方信号与 `lifetime.signal` 的代码可以直接传入调用方信号。
- `context.events`、`context.contributions` 和 Platform 的全部操作都是可独立传递的函数，与 Host、Catalog 的操作以及 `context.lifetime` 一致，可以解构或传给其他函数。
- `dougong/advanced` 导出 `isTrimmedText`，即 Core 与 Platform 共用的标识规则。

## 修复与内部整理

- Instance 以普通清理撤销 `context.logger`，不再通过 `ResourceAuthority` 把它作为资源接管。它与事件、贡献作用域一样，是 Core 自有的作用域，不是资源。
- `emit` 在拒绝候选阶段发出事件之前先校验 Event 令牌，因此误用的 Contract 在任何阶段都报告 `TypeError`。
- `MemoryLoader` 只捕获一次 map 的迭代器，并拒绝缺少 `ReadonlyMap` 方法的对象。
- 共享底层原语从 `src/internal` 移到 `src/primitives`。ChangeSet、规划器、Engine 和 Lifetime 的内部实现让每个事实只有一个所有者，去掉了重复状态、转发包装和字面量阶段字符串。

## 发布验证

发布脚本在目标版本上执行完整 `pnpm check`，覆盖生成文件、类型、lint、格式、测试与按包覆盖率、未使用代码、依赖和架构边界、构建、公开 API、Node 与三种真实浏览器中的打包消费者，以及双语文档。上传前后核对经过消费者验证的实际归档。

完整变更：[v0.13.0…v0.14.0](https://github.com/Tangerg/dougong/compare/v0.13.0...v0.14.0)。[English release notes](../en/reference/release-0.14.0.md)。
