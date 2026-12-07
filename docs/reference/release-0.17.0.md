# Dougong 0.17.0

升级应用使用的所有 Dougong 包到 0.17.0。Core 的诊断只更新借用所影响的条目，Reactive 减少了计算依赖跟踪和失效传播的开销。

## 从 0.16.0 升级

- 用契约种类和 ID 共同标识契约。Service、Event 和 ExtensionPoint 可以使用相同的 ID。按 ID 混合索引这三种契约的应用需要同时记录种类，并移除对 `CONTRACT_CONFLICT` 的处理。[Core API](./core-api.md)
- 向 `createPlatform({ host })` 传入 `createHost()` 返回的 Host。使用自定义 Host 适配器的应用需要改为传入实际的 Host。[Platform 规范](./platform.md)
- 将 `VersionedSnapshotView` 改为 `SnapshotView`。Host 诊断和 `SnapshotPublisher.view` 通过 `get()` 和 `subscribe()` 提供观察。用 `host.stateRevision` 和 `host.status` 跟踪 Host 执行状态，继续用诊断订阅接收借用等执行活动。[Core 诊断](./core-api.md)
- 一次激活会并发加载 Artifact，随后并发发起 `activate` 准入。让 Loader 和 Authorizer 支持并发调用。需要逐个弹窗询问用户的 Authorizer 应自行串行化调用。首个失败会结束同次激活的其余等待。[外部插件交付](../guide/platform.md)

完成迁移后，运行应用的类型检查和集成测试。

[与 0.16.0 的完整差异](https://github.com/Tangerg/dougong/compare/v0.16.0...v0.17.0) · [English release notes](../en/reference/release-0.17.0.md)
