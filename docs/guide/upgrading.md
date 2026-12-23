# 升级指南

将应用使用的 Dougong 包一起升级到同一版本，再运行应用的类型检查和集成测试。

## 尚未发布

main 分支包含以下不兼容改动。

- `host.diagnostics` 只随提交、状态和失败记录变化。每个 Instance 占用的资源改从 `host.instances` 读取：
  - `host.diagnostics.get().installations[n].lifetime` 改为在 `host.instances.get()` 中查找对应的 `installation`，再读它的 `lifetime`。
  - `host.diagnostics.get().unresolved` 改为 `host.instances.get()`。隔离后仍在列表中的 Instance 就是尚未释放完的部分。
  - 需要观察任务、借用或迟到清理时，订阅 `host.instances`。
- `platform.diagnostics.get().registrations` 从按名称索引的记录改为数组，与 Host 快照一致。按名称读取改用 `find`，已持有 Registration 时直接读 `registration.snapshot`。
- setup 在自己的提供者就绪后立即开始，不再等待同一批里无关的 setup。`plan.report` 的 `bindings`、`candidates`、`stopOrder` 和同一次启动发布的贡献改按声明顺序排列，只有提供者会提前到消费者之前。
- 每个失败只交付一次。命令执行期间的失败都由该命令的拒绝携带，不再同时交给 `onError`。
  - 隔离时，`error.cause.errors` 与 `host.diagnostics.get().error.errors` 中每个失败占一条，不再按 Lifetime 嵌套。
  - 隔离报告之后才失败的 setup 也以 `HOST_QUARANTINED` 交给 `onError`，原错误在 `cause` 中。
  - `details.phase` 不再出现 `publish`。
- `shutdownDeadline` 约束一次等待，而不是每个 Lifetime。随 Instance 一起退出的子 Lifetime 共用同一个期限，一处挂起只产生一个 `SHUTDOWN_TIMEOUT`。
- `LifetimeSnapshot.unresolved` 的每一项都有数值 `id`，包括 `shutdown`，并按失败的先后排列。
- 一个 Instance 的监听和贡献按登记顺序发布，不再先发布根 Lifetime 的登记，再发布子 Lifetime 的登记。
- `observe` 从 `@dougongjs/reactive` 移到 `dougong`，第一个参数必须是 Core 的 Lifetime，不再接受自行拼装的 `{ child, defer, spawn }`。[用法](./lifetime.md#observe)
  - 自定义所有者改为传入 `context.lifetime`，回调收到当前值的子 Lifetime。属于这个值的贡献和监听把它作为最后一个参数，例如 `contributions.add(point, key, value, lifetime)`。
  - `Observer` 的类型参数改为 `Observer<T, Result>`。`ObservationOwner`、`ObservationTask`、`BridgeOwner` 和 Reactive 导出的 `CancellationSignal` 已删除。
  - 插件已封闭、消费者仍在退出时，源的变化不再提前释放当前值的资源。
- `bridge(owner, source)` 改为 `bridge(source)`，返回带标准释放方法的信号。由 Lifetime 管理时写 `lifetime.use(bridge(source))`。
- 传给 `createPlatform` 的 `host` 应是 `createHost` 的返回值。Platform 不再检查包装过的 Host 返回的诊断订阅。
- 激活只检查目标的依赖闭包，以及依赖本次更新或移除内容的已安装 Registration：
  - 其他 Registration 的依赖问题不再阻止激活，没有匹配的事件总是兑现 `undefined`。激活依赖缺失的消费者即可补回它的依赖。
  - `ActivationPreview.blockers` 先列依赖闭包的问题，再列已安装消费者的问题。
- `dougong/advanced` 不再导出 `synchronousValues`，改用 `for…of` 或展开语法。`walkDependencies` 在进入节点时一次读完它的依赖。

## 已发布版本

| 已发布版本 | 从上一版升级 |
| --- | --- |
| 0.24.1 | 加快重复事件匹配，修复释放被拒后首次通知中的激活请求。[发布说明](../reference/release-0.24.1.md) |
| 0.24.0 | 原生释放协议、取消信号和贡献视图。[发布说明与迁移](../reference/release-0.24.0.md) |

早期发布说明和迁移步骤可从归档索引逐项打开。[早期升级文档](https://github.com/Tangerg/dougong/blob/v0.24.0/docs/guide/upgrading.md) · [所有源码标签](https://github.com/Tangerg/dougong/tags)
