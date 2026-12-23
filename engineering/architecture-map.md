# Dougong 工程架构图

## 包依赖

箭头指向依赖。`dougong/contracts` 单独公开契约，`dougong/advanced` 公开组合工具。两个入口都属于 Core。Core 和 Reactive 各自发行，两者共用的协议由同一份源码生成到包内。[共享原语](../shared/runtime-primitives)

```mermaid
flowchart LR
    App["examples / 应用"] --> Platform["@dougongjs/platform"]
    App --> Core["dougong · dougong/advanced"]
    App --> Contracts["dougong/contracts"]
    Contracts --> Tokens["契约实现"]
    Core --> Tokens
    App --> Reactive["@dougongjs/reactive"]
    Platform --> Core
```

包内职责目录的允许方向在[架构检查脚本](../tooling/architecture/check-architecture.mjs)中声明，`pnpm check:architecture` 按 TypeScript 导入校验。

## 运行中替换插件

`host.plan(change)` 捕获当前修订、绑定和影响范围。下图跟踪一笔会替换运行中 Instance 的 `host.apply(plan)`。已停止的 Host 可以直接提交声明，下次启动再运行 setup。[Engine 执行入口](../packages/dougong/src/execution/engine.ts) · [事务与恢复](../docs/guide/transactions.md)

```mermaid
flowchart TD
    Plan["Plan"] --> Gate{"检查所属 Host、修订和消费状态"}
    Gate -->|无效| Rejected["执行前拒绝"]
    Gate -->|有效| Borrow{"受影响的代次有前台借用？"}
    Borrow -->|有| Busy["返回 HOST_BUSY，保留 Plan"]
    Borrow -->|无| Stop["消费 Plan，按依赖关系停止旧代次"]
    Stop -->|安全退出| Setup["提供者就绪后准备候选代次"]
    Setup -->|全部就绪| Commit["Engine 一次提交并发布"]
    Setup -->|准备失败| Restore["清理候选，按旧声明和已验证配置重建"]
    Restore -->|恢复成功| Failed["旧声明继续服务，本次变更失败"]
    Stop -->|退出失败| Quarantine["隔离整个 Host，报告未完成义务"]
    Commit -->|发布失败| Quarantine
    Restore -->|清理或恢复失败| Quarantine
```

## 修改落点

| 要改变的行为 | 权威实现 |
| --- | --- |
| 插件声明、配置、Service 绑定和 Plan 的影响范围 | [composition](../packages/dougong/src/composition) |
| 执行准入、原子提交、恢复、隔离及代次的退出次序 | [execution](../packages/dougong/src/execution) |
| 任务、借用和资源释放 | [lifetime](../packages/dougong/src/lifetime) |
| 贡献的发布值、事件投递与快照通知 | [contributions](../packages/dougong/src/contributions)、[events](../packages/dougong/src/events)、[observation](../packages/dougong/src/observation) |
| Artifact 修订、Registration 选择、准入与加载 | [Platform](../packages/platform/src) |
| 信号依赖、订阅、资源观察与替换 | [Reactive](../packages/reactive/src) |

公开契约与工程验证各有入口。[架构设计](../docs/reference/architecture.md) · [测试准则](./testing.md) · [检查与发布](../docs/reference/guards.md)
