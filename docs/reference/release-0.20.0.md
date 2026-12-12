# Dougong 0.20.0

将应用使用的 Dougong 包一起升级到 0.20.0。公开入口保持不变。这一版修复了读取贡献失败和观察注销失败时的资源泄漏，并减少了配置变更和读取成员列表的开销。

## 从 0.19.0 升级

- 只修改配置时，计划复用已提交的服务绑定，运行中的 Host 仍会重启受影响的实例。配置验证器按变更顺序运行，请检查依赖首个报错顺序的测试。[事务](../guide/transactions.md)
- `retainContributions` 在读取 `value` 前接管租约，读取失败也会归还。选择函数决定展示顺序，保留的租约按获取顺序归还。[Core API](./core-api.md)
- 事件、贡献和日志方法不再计入 `cleanups`。清理期间仍可写日志，等待超时也不例外。关闭工作结束后，即使子资源清理失败，调用保留的日志方法也会抛出 `LIFETIME_DISPOSED`。[Lifetime](../guide/lifetime.md)
- `platform.catalog.list()` 和 `platform.registrations()` 在成员不变时返回同一个冻结数组。重新选择同名 Artifact 会更新原有 Registration。需要比较前后状态时，请保存诊断快照。[Platform](../guide/platform.md)
- 提前关闭观察时，即使所有者注销失败，本地订阅和子资源也会清理。两边独立失败时，检查 `AggregateError.errors`，本地错误排在前面。两边传回同一个错误时只报告一次。[Reactive](../guide/reactive.md)

升级后运行应用的类型检查和集成测试。

[与 0.19.0 的完整差异](https://github.com/Tangerg/dougong/compare/v0.19.0...v0.20.0) · [English release notes](../en/reference/release-0.20.0.md)
