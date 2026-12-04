# Dougong 0.16.0

0.16.0 统一了首次安装与运行中变更的提交方式，也改变了异步结果的读取方式。使用 0.15.0 的应用需要调整调用。[逐项迁移指南](../guide/migrating-to-0.16.md)

- Core 通过 `host.plan` 和 `host.apply` 提交安装。用 `change.configure` 修改配置，用 `change.replace` 替换插件。
- `host.use` 直接返回借用回调的结果，`lifetime.acquire` 直接返回资源。同一份 Core 下，一个外部资源同时只能由一个 Lifetime 接管。
- Platform 通过 `load` 和 `authorize` 函数接入加载与权限策略。用 `activate(event)` 激活插件，用 `activate([], { remove })` 移除注册。
- Reactive 的 `bridge` 和 `observe` 在接入时绑定来源操作。更换来源时，先释放已有连接再重新接入。释放类型使用 TypeScript 全局的 `Disposable` 和 `AsyncDisposable`。

[与 0.15.0 的完整差异](https://github.com/Tangerg/dougong/compare/v0.15.0...v0.16.0) · [English release notes](../en/reference/release-0.16.0.md)
