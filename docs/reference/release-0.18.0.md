# Dougong 0.18.0

将应用使用的所有 Dougong 包一起升级到 0.18.0。本版修复贡献租约、取消与异步任务的资源释放，并减少规划、诊断、贡献发布和 Catalog 枚举的开销。

## 从 0.17.0 升级

- 归还 `ContributionLease` 后，读取其 `value` 现在会抛出 `LIFETIME_DISPOSED`。仅在租约有效期间访问贡献；需要再次使用时，通过贡献视图重新借用。归还会解除对贡献值的引用。[Core API](./core-api.md)
- 自定义 Reactive 调度器返回的任务必须提供有效的 PromiseLike 完成回执。缺少回执或返回普通值会导致观察构造失败，并释放已取得的任务、订阅和子所有者。任务在调度回调执行前结束时，观察也会关闭；等待观察句柄的异步释放以取得清理结果。[响应式与观察](../guide/reactive.md)

## 修复与改进

- Core 在租约释放触发嵌套发布后通知保留式读者，并在隔离时解除对可执行声明的引用。子 Lifetime 与诊断缓存也会释放已结束的所有者。
- 取消保留独立发生的失败；没有显式原因的准备失败向同次操作广播同一个原因。框架创建的取消原因不会通过调用栈保留已退出的所有者。`dougong/advanced` 新增 `freezeAbortReason`，供需要同一取消原因语义的适配器使用。[Core API](./core-api.md)
- 同步边界与任务观察依据原生 Promise 的实际结算，包括跨 realm Promise；结构化 thenable 的 `then` 方法只读取一次。配置校验器返回畸形结果时会被拒绝，Manifest 读取失败保留原始 `cause`。
- Core 复用未变更的 Lifetime 诊断子树和 Installation 条目，只发布变化的贡献；Group 编辑直接针对已提交的安装图规划。Reactive 以迭代方式检查依赖图，Platform 只枚举仍可用的 Artifact，并保持添加顺序。

完成迁移后，运行应用的类型检查和集成测试。

[与 0.17.0 的完整差异](https://github.com/Tangerg/dougong/compare/v0.17.0...v0.18.0) · [English release notes](../en/reference/release-0.18.0.md)
