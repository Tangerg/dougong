# 架构与设计理由

应用在 Host 上声明、规划并提交插件变更。Platform 将发行物的选择和准入编译成同一条执行路径。Reactive 只管理值，可以独立使用。Core 的 `observe` 让插件资源跟随这些值重建。[包依赖与执行流程图](https://github.com/Tangerg/dougong/blob/main/engineering/architecture-map.md)

## 谁可以改变什么

| 事实 | 所有者 | 应用读取或改变它的方式 |
| --- | --- | --- |
| 已提交的安装图、绑定、运行代次和修订 | Engine | 通过 `host.apply(plan)` 提交安装变更，通过 `host.diagnostics.get()` 读取快照 |
| 某份 Plan 是否还能执行 | 发出它的 Host | 保留原 Plan 交给 `apply`。可序列化的 `plan.report` 用于预览 |
| 某次运行的任务、租约、子树和释放义务 | Lifetime | 在插件上下文登记工作，在借用结束或所有者退出时释放，通过 `host.instances.get()` 查看 |
| 单个扩展点内的发布顺序和每次发布的身份 | ContributionStore | `view.get()` 列出已发布条目，`lease.entry` 和 `row.entry` 指向实际借用的那一次发布 |
| 可用的 Artifact 修订 | Catalog | 添加、查询或撤回指定修订 |
| 选中的 Artifact 修订 | Registration | 用 `platform.select` 改选，通过 `selectedArtifact` 读取 |
| 已实际安装的 Artifact 来源 | Engine 的安装提交 | 从 `registration.snapshot?.activeOrigin` 读取 |

改选后如果新插件未能激活，Registration 可以指向新修订，已安装来源仍指向旧修订。应用由此能分别显示用户的选择和正在运行的版本。

## 插件如何获得能力

Service 依赖写在 `requires` 中，setup 从 `context.dependencies` 得到该代次的提供者。替换提供者会重建受影响的消费者，使每个代次内部的引用保持稳定。应用通过 `host.useSync` 借用至同步回调结束，或通过 `host.use` 借用至异步结果落定。两种调用共用 Engine 的准入判断与 Lifetime 的前台借用计数。

ExtensionPoint 适合开放的贡献集合，选择与排序归读取方。Event 传递一次广播并等待参与的监听器完成。Group 表达安装归属和批量移除。权限由应用的准入策略决定。需要执行不受信任的代码时，应用须提供独立的执行边界。[核心概念](../guide/concepts.md) · [插件交付](../guide/platform.md)

## 一笔变更何时可见

规划捕获声明与配置，检查依赖、影响范围及顺序。执行前会核对 Plan 的 Host、基线修订和消费状态。受影响的前台借用仍在进行时，Host 在产生执行副作用前拒绝，Plan 仍可在同一修订重试。[忙碌错误](./errors.md)

运行中的 Host 按依赖关系准备所有候选，随后一起发布服务绑定、监听器、贡献和安装来源。候选失败时先清理，再从旧声明和已验证配置重建受影响的代次。网络请求和文件写入由应用自行管理。停止态的提交只更新声明，下次启动才运行 setup。[事务与变更](../guide/transactions.md)

## 退出与隔离 {#quarantine}

退出按当前运行代次的实际绑定排序。消费者清理时仍可能使用提供者，所以要等消费者安全退出再释放提供者。独立分支可以继续清理。超时只结束等待，底层任务仍可能运行。[生命周期与资源](../guide/lifetime.md)

释放或恢复失败使 Engine 无法保证整张图的一致性时，整个 Host 进入终态 `quarantined`。诊断继续记录迟到的退出和遗留义务。将工作交给新 Host 前，应用需要确认共享文件、连接或其他外部资源已经可以接管。[隔离后的处理步骤](../guide/transactions.md#quarantine)
