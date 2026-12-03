# Dougong 架构地图

基线为 `96db419`，即 `v0.15.0` 后第 20 个提交。应用通过 Core 声明插件依赖和资源生命周期，通过 Platform 选择和交付插件，通过 Reactive 组合响应式值与资源。产品级契约以[架构参考](../docs/reference/architecture.md)和[公开 API 清单](../tooling/architecture/public-api.json)为准。

## 包依赖

箭头从调用方指向依赖。应用可以独立使用三个包，Platform 使用 Core 的公开入口。Core 和 Reactive 的四项共享基础协议由 [tooling/internal](../tooling/internal) 生成到各自的包，发布后无需依赖对方。

```mermaid
flowchart LR
    Examples["examples / 应用"] --> Core["dougong / dougong/advanced"]
    Examples --> Platform["@dougongjs/platform"]
    Examples --> Reactive["@dougongjs/reactive"]
    Platform --> Core
```

## 模块依赖

下表按生产源码归并工作区内的直接依赖，包含类型依赖。包内入口聚合对应包的公开导出。运行包、示例、仓库工具、根配置和 VitePress 源码都是依赖图的入口。站点主题引用的本地样式另行核对文件是否存在。循环、分层和源码规则共用 TypeScript 解析出的模块。[架构守卫](../tooling/architecture/check-architecture.mjs) · [文件依赖图](../tooling/architecture/analyze-dependencies.mjs)

| 包 | 职责 | 直接依赖 |
| --- | --- | --- |
| Core | `primitives` | — |
| Core | `contracts` | `primitives` |
| Core | `observation` | `contracts`、`primitives` |
| Core | `lifetime` | `contracts`、`observation`、`primitives` |
| Core | `events` | `contracts`、`lifetime` |
| Core | `contributions` | `contracts`、`lifetime`、`observation`、`primitives` |
| Core | `composition` | `contracts`、`contributions`、`events`、`lifetime`、`primitives` |
| Core | `inspection` | `composition`、`contracts`、`lifetime` |
| Core | `execution` | `composition`、`contracts`、`contributions`、`events`、`inspection`、`lifetime`、`observation`、`primitives` |
| Platform | `errors` | Core |
| Platform | `artifacts` | Core、`errors` |
| Platform | `admission` | Core、`artifacts`、`errors` |
| Platform | `loaders` | — |
| Platform | `catalog` | Core、`artifacts`、`errors` |
| Platform | `activation` | Core、`admission`、`artifacts`、`catalog`、`errors`、`loaders` |
| Reactive | `async-result`、`disposal-runtime`、`failures` | — |
| Reactive | `abort` | `async-result` |
| Reactive | `protocol` | `async-result`、`disposal-runtime` |
| Reactive | `signals` | `async-result`、`failures`、`protocol` |
| Reactive | `bridge` | `failures`、`protocol`、`signals` |
| Reactive | `observe` | `abort`、`async-result`、`failures`、`protocol` |
| Examples | 学习路径、集成示例和基准 | Core、Platform、Reactive |

仓库工具也有明确的调用方向。下表列出三条独立命令在本仓库内使用的能力。

| 工具 | 自己负责 | 使用的能力 |
| --- | --- | --- |
| `tooling/architecture` | 解析模块图、检查职责边界、核对发行声明和文档 | 工作区包清单、运行版本与配置投影、打包消费者的 TypeScript 配置 |
| `tooling/consumer` | 准备候选包，在临时消费者中安装并运行 | 打包归档、工作区包清单、运行版本。消费者代码从四个公开入口调用运行包 |
| `tooling/release` | 组织发布会话、回读注册表、提交 Git 发行记录 | 复用 consumer 的候选包处理、归档与包清单，通过 `pnpm check` 运行完整门禁 |

## 状态和业务规则的所有者

| 事实 | 写入或发布者 | 读取方式与边界 |
| --- | --- | --- |
| 契约 ID 与种类 | 各契约工厂声明身份，Core 的 `ContractRegistry` 登记 Host 内已接纳种类 | 插件声明和 Host 借用按种类读取身份字段。可选 Service 从包装中捕获，准备阶段的声明随提交生效 |
| 安装意图、分组归属和候选依赖图 | `ChangeSet` 暂存意图。插件声明入口检查自身的提供与依赖。`InstallationGraph` 编译跨安装的绑定和依赖层，由依赖层派生完整顺序 | Installation、Group 和 PlanReport 暴露只读信息，纯 Group 提交复用已提交图与配置 |
| 配置值 | `captureConfiguration` 读取普通记录和数组，冻结捕获结果。Standard Schema 的输出经过相同捕获 | 安装声明保有输入，Engine 保存已验证的配置供准备与回滚使用 |
| Installation 的状态和来源 | Plan 从草案的安装操作接管新身份，提交后句柄读取 Engine，移除或隔离时切换为终态数据 | 同一个公开句柄从当前投影分别读取 `status` 和 `origin` |
| 已提交图、状态修订、活跃 Instance 和隔离 | Core 的 `Engine` | `Host` 统一进入规划、提交、借用或诊断 |
| Plan 的 Host 身份、基线与消费状态 | Core 的 `PlanAuthority` 在修订期间持有内部转换 | `PlanReport` 只投影数据，供调用方检查或留档 |
| 资源接管、任务、子树、借用与释放义务 | `Lifetime` 及其义务记录，Core 记录对象接管。`Retirements` 协调消费者先于提供者退出 | 释放开始时由唯一的 Promise 接管义务，重入共享结果。超时只影响等待，未完成的义务仍归 Lifetime |
| 事件和贡献 | `EventHub` 管理监听。`ContributionStore` 拥有贡献当前值、发布值和借用目标，`ContributionRegistry` 协调批次，Lifetime 撤回资源 | 写入句柄只修改自己登记的记录，贡献借用读取最近一次发布值。插件视图的订阅由其 Lifetime 撤回，`retainContributions` 管理自己的订阅、回调和选中租约 |
| 发行物及当前选择 | `Catalog` 拥有可选 Artifact，`RegistrationRecord` 推进选择修订。`ActivationPlan` 捕获各注册在本次激活中的选择或移除修订 | 预览、操作状态、加载与提交读取同一份计划，提交前以 Core 最新提交来源重新校验 |
| 模块加载与准入 | `LoadedModules` 管理每个 Artifact 的加载等待与缓存，Platform 在构造时捕获应用的加载和准入方法，`authorizeArtifact` 执行准入请求 | 同一个捕获的策略方法分别执行加载准入和最终 Plan 的激活准入 |
| 响应式值与依赖 | `SignalNode`、`ComputedNode` 与包内调度。每次写入先传播依赖失效，再按订阅顺序通知。每个订阅负责从节点和所属队列同时撤回 | bridge 读外部 Readable。observe 启动当前子代次的释放时，用该次释放的 Promise 替换回调。后续关闭共享结果 |
| 日志和诊断 | Instance 的 Lifetime 撤回作用域内的日志方法。`SnapshotPublisher` 发布状态，订阅自己持有监听回调 | 退订和关闭发布者都从待投递队列中移除同一订阅。Platform 持有它对 Host 的诊断订阅 |
| 版本、归档与发行记录 | 包清单声明发布内容。发布会话拥有私有 staging、核验结果及恢复义务。注册表与 Git 持有各自的提交事实 | 只有经过打包消费者核验、注册表回读和来源校验的产物才进入 Git 发行记录 |

Core 的安装变更经由 `host.change()` → `host.plan()` → `host.apply()`。启动和停止直接从已提交的安装图准备转换，与安装变更进入同一个执行器。Platform 先对选中修订准入和加载，再将一组选择及移除编译为一个 Core Plan。应用从 Host 取得结构化借用和诊断，从 Reactive 取得信号和观察工具。外部副作用归应用或适配器管理。

## 技术方案和验证

| 面向 | 当前方案 | 权威位置 |
| --- | --- | --- |
| UI 与文档 | VitePress 默认主题和一份局部 CSS，双语导航由同一路由清单生成 | [站点配置](../docs/.vitepress/config.mts)、[主题](../docs/.vitepress/theme) |
| API 与数据校验 | ESM 和 TypeScript 公开声明。API 清单记录各入口的导出和双语文档路径。Core 配置使用 Standard Schema，Platform Manifest 使用 Zod 与 semver | [API 清单](../tooling/architecture/public-api.json)、[配置捕获](../packages/dougong/src/composition/configuration.ts)、[Manifest](../packages/platform/src/artifacts/manifest.ts) |
| 状态、存储与缓存 | 核心事实在内存中由明确对象持有，外部存储由应用提供。发行物缓存、加载等待与快照缓存职责各异 | 所有权表及 [Core 架构参考](../docs/reference/architecture.md) |
| 权限、身份和环境 | 应用提供准入策略，加载隔离由部署环境提供。npm 会话使用工具自己的认证 | [准入](../packages/platform/src/admission/permissions.ts)、[发布请求](../tooling/release/release-request.mjs) |
| 错误、重试与观测 | 错误码在包内具名声明，诊断记录可序列化投影。恢复与重试由实际义务的所有者决定 | [Core 错误](../packages/dougong/src/contracts/errors.ts)、[Platform 错误码](../packages/platform/src/errors/error-codes.ts)、[Lifetime 指南](../docs/guide/lifetime.md) |
| 配置、构建和开发 | pnpm 工作区、TypeScript、Vite、Vitest、Oxlint、Prettier、Knip、Playwright。包清单的导出派生构建入口、源码路径和分层守卫的公开边界，运行版本统一声明 | [工作区命令](../package.json)、[入口解析](../tooling/packages.mjs)、[运行版本](../tooling/runtime-baseline.mjs)、[CI](../.github/workflows/ci.yml) |
| 发行与外部验证 | 打包消费者提供模块与环境类型配置。声明守卫按它检查全部发行声明，临时消费者运行实际 tarball。发布测试在临时仓库运行 | [消费者配置](../tooling/consumer/tsconfig.json)、[声明守卫](../tooling/architecture/declaration-surface.mjs)、[消费者](../tooling/consumer/check-consumer.mjs) |

修改业务概念时，从所有权表定位写入者，从模块依赖表确认允许的调用方向。改动公开契约时，同批更新对外文档、类型断言、已构建入口检查和实际消费者。日常进展见[治理记录](./architecture-governance.md)，取舍见[架构决策](./architecture-decisions.md)。

## 并行修改的边界

Core 的依赖改动从 `composition` 开始，涉及安装顺序或退出时由 `execution` 和 `lifetime` 的行为用例覆盖。Platform 的交付改动从 Artifact、准入或激活的责任目录开始，通过公开 Host 路径验证实际提交。Reactive 的信号与结构适配器可以在包内独立演进，由示例验证真实 Core 生命周期组合。

共享协议归 `tooling/internal`，发布清单和运行版本分别归包的 `package.json` 和 `tooling/runtime-baseline.mjs`。改动跨越这些边界时，生成检查、层级守卫、发行声明和打包消费可以发现漏迁移的下游。相同所有权或契约的修改在同一个变更中完成。
