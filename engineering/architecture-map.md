# Dougong 架构地图

本文描述当前主线。应用通过 Core 声明插件依赖和资源生命周期，通过 Platform 选择和交付插件，通过 Reactive 组合响应式值与资源。产品级契约以[架构参考](../docs/reference/architecture.md)和[公开 API 清单](../tooling/architecture/public-api.json)为准。

## 包依赖

箭头从调用方指向依赖。应用可以独立使用三个包，Platform 使用 Core 的公开入口。Core 和 Reactive 的共享基础协议（含订阅排队、投递与撤回）由 [shared/runtime-primitives](../shared/runtime-primitives) 生成到各自的包，发布后无需依赖对方。

```mermaid
flowchart LR
    Examples["examples / 应用"] --> Core["dougong / dougong/advanced"]
    Examples --> Platform["@dougongjs/platform"]
    Examples --> Reactive["@dougongjs/reactive"]
    Platform --> Core
```

## 计划与执行权限

Plan 只携带一个 Host、一个状态修订上的执行权限，且只能消费一次。服务、监听、贡献和 origin 在同一个发布边界可见，无法确认释放完成的义务在隔离后仍归 Lifetime。外部网络或文件副作用不在原子发布的保证内。

```mermaid
flowchart TD
    Intent["ChangeSet"] --> Planner["Planner"]
    State["已提交状态 + stateRevision"] --> Planner
    Planner --> Plan["不可变 Plan + 报告"]
    Plan --> Gate{"Host 权限、修订、未消费？"}
    Gate -->|有效| Engine["Engine 转换"]
    Gate -->|无效| Rejected["拒绝，不产生执行效果"]
    Engine -->|提交| State
    Engine -->|准备失败且清理安全| Restored["恢复原声明"]
    Restored --> State
    Engine -->|义务未解除| Quarantined["隔离 + 诊断"]
```

## 模块依赖

[生产模块直接依赖表](./module-dependencies.md)列出三个运行包、公开入口和示例实际使用的工作区依赖，包含类型导入。变更首次引入或最后一次使用某个方向时，运行 `pnpm check:architecture --write-map` 可更新表格。常规架构检查会发现过期的表格。

[架构守卫](../tooling/architecture/check-architecture.mjs)定义允许的包和职责方向。[文件依赖图](../tooling/architecture/analyze-dependencies.mjs)同时覆盖运行包、示例、测试、仓库工具、根配置及 VitePress 源码，供循环、分层和源码检查共用。站点主题的本地样式在导入处核对文件是否存在。

仓库工具也有明确的调用方向。下表列出三条独立命令在本仓库内使用的能力。

| 工具 | 自己负责 | 使用的能力 |
| --- | --- | --- |
| `tooling/architecture` | 解析模块图、检查职责边界、核对发行声明和文档 | 工作区包清单、运行版本与配置投影、打包消费者的 TypeScript 配置 |
| `tooling/consumer` | 准备候选包，在临时消费者中安装并运行 | 打包归档、工作区包清单、运行版本。消费者代码从四个公开入口调用运行包 |
| `tooling/release` | 组织发布会话、回读注册表、提交 Git 发行记录 | 复用 consumer 的候选包处理、归档与包清单，通过 `pnpm check` 运行完整门禁 |

## 状态和业务规则的所有者

| 事实 | 写入或发布者 | 读取方式与边界 |
| --- | --- | --- |
| 契约 ID 与种类 | 各契约工厂声明身份，Core 的 `ContractRegistry` 登记 Host 内已接纳种类 | 插件声明捕获别名、种类、ID 和可选性。建图、实例输出、Plan、Host 诊断与插件说明读取同一份契约。Host 借用单独验证调用方提供的 token |
| 安装意图、分组归属和候选依赖图 | `ChangeSet` 暂存意图。安装与替换共用 `InstallationDeclaration`，稳定的 ID 和 Group 在首次安装时指定。插件声明入口检查自身的提供与依赖。`InstallationGraph` 沿已解析的服务绑定计算依赖层和环路径，按声明顺序排列同层安装 | 规划直接验证签发的 Group 身份及新增归属边，纯 Group 提交复用已提交图与配置 |
| 配置值 | `captureConfiguration` 读取普通记录和数组，冻结捕获结果。插件声明捕获 Standard Schema 的验证和导出方法。验证器输出经过相同的数据捕获 | 草案捕获输入，规划后安装图仅保留已验证的输出，Instance 在准备和回滚时读取该输出 |
| Installation 的状态和来源 | `host.plan()` 从草案接管新身份。规划版本从配置验证开始持有待安装状态，提交后句柄读取 Engine，移除或隔离时切换为终态数据 | 同一个公开句柄从当前投影分别读取 `status` 和 `origin` |
| 已提交图、状态修订、活跃 Instance 和隔离 | Core 的 `Engine` | `Host` 统一进入规划、提交、借用或诊断 |
| Plan 的 Host 身份、基线与消费状态 | Core 的 `PlanAuthority` 登记签发和消费，每个 `PlanRevision` 管理该版本的候选转换及待安装状态。Core 发布修订时通过 `plan.revisionSignal` 通知等待者 | `PlanReport` 只投影数据，按安装投影影响原因，按准备顺序投影候选来源，供调用方检查或留档 |
| 资源接管、任务、子树、借用与释放义务 | `Lifetime` 及其义务记录，Core 记录对象接管。Instance 绑定 Service 时在实际提供代次登记消费者，成功退出时解除绑定。`Retirements` 据此安排退出顺序 | 释放开始时由唯一的 Promise 接管义务，重入共享结果。隔离时 Engine 直接从仍持有的 Instance 生成未完成清单，超时的义务继续归 Lifetime |
| 事件和贡献 | `EventHub` 管理监听。`ContributionStore` 拥有贡献当前值、发布值和借用目标。每次 Engine 转换通过 `ContributionRegistry` 收集待发布的 Store，提供方的 Lifetime 决定租约准入并撤回资源 | 写入句柄只修改自己登记的记录，贡献借用读取最近一次发布值。插件视图的订阅由其 Lifetime 撤回。`retainContributions` 先按数组下标捕获发布的 ID，每个不同 ID 只尝试借用一次。选择顺序由选择函数决定 |
| 发行物及当前选择 | `Catalog` 拥有可选 Artifact，写入由 Platform 当前生命周期准入。`RegistrationRecord` 推进选择修订并投影唯一的注册快照。`ActivationPlan` 捕获各注册在本次激活中的选择或移除修订 | 提交选择时检查不可变名称，入队后在整批写入前复核可用性。预览和激活用同一规则匹配事件。激活按入队顺序从已接纳的选择中规划 |
| 进行中的激活与完成 | Platform 登记与移除活跃操作。每个操作持有本次取消信号、向 Core 交接的标记和完成回执 | 改选按所涉 Registration 取消准备中的操作。关闭等待已登记操作的回执 |
| 模块加载与准入 | `createModuleLoader` 按 Artifact 复用 `SharedLoad`，Platform 在构造时捕获应用的加载和准入方法，`authorizeArtifact` 执行准入请求 | `waitForResult` 为每次外部调用提供独立取消信号，`SharedLoad` 在最后一个等待者退出时取消共享工作。最终准入核对计划版本和安装归属，按 `report.candidates.installations` 的顺序授权 |
| 响应式值与依赖 | `SignalNode`、`ComputedNode` 与包内调度。刷新路径同时记录正在校验或收集的输入。每次写入先传播依赖失效，再按订阅顺序通知。每个订阅负责从节点和所属队列同时撤回 | bridge 读外部 Readable。observe 启动当前子代次的释放时，用该次释放的 Promise 替换回调。后续关闭共享结果 |
| 日志和诊断 | Instance 的 Lifetime 撤回作用域内的日志方法。`SnapshotPublisher` 发布状态，订阅自己持有监听回调 | 退订和关闭发布者都从待投递队列中移除同一订阅。Platform 持有对 Host 的诊断订阅，用 `host.diagnostics.version()` 感知变化，Registration 从持有的 Installation 投影状态，句柄与 Platform 诊断共用该冻结快照 |
| 版本、归档与发行记录 | 包清单声明发布内容。发布会话拥有私有 staging、核验结果及恢复义务。注册表与 Git 持有各自的提交事实 | 只有经过打包消费者核验、注册表回读和来源校验的产物才进入 Git 发行记录 |

Host 从空图和修订零开始。首次安装与后续变更都经由 `host.change()` → `host.plan()` → `host.apply()`。启动和停止直接从已提交的安装图准备转换，与安装变更进入同一个执行器。Platform 先对选中修订准入和加载，再将一组选择及移除编译为一个 Core Plan。应用从 Host 取得结构化借用和诊断，从 Reactive 取得信号和观察工具。外部副作用归应用或适配器管理。

## 技术方案和验证

| 面向 | 当前方案 | 权威位置 |
| --- | --- | --- |
| UI 与文档 | VitePress 默认主题和一份局部 CSS，双语导航由同一路由清单生成 | [站点配置](../docs/.vitepress/config.mts)、[主题](../docs/.vitepress/theme) |
| API 与数据校验 | ESM 和 TypeScript 公开声明。API 清单记录各入口的导出和双语文档路径。Core 配置使用 Standard Schema，Platform Manifest 使用 Zod 与 semver | [API 清单](../tooling/architecture/public-api.json)、[配置捕获](../packages/dougong/src/composition/configuration.ts)、[Manifest](../packages/platform/src/artifacts/manifest.ts) |
| 状态、存储与缓存 | 核心事实在内存中由明确对象持有，外部存储由应用提供。发行物缓存、加载等待与快照缓存职责各异 | 所有权表及 [Core 架构参考](../docs/reference/architecture.md) |
| 权限、身份和环境 | 应用提供准入策略，加载隔离由部署环境提供。npm 会话使用工具自己的认证 | [准入](../packages/platform/src/admission/permissions.ts)、[发布请求](../tooling/release/release-request.mjs) |
| 错误、重试与观测 | 错误码在包内具名声明，诊断记录可序列化投影。恢复与重试由实际义务的所有者决定 | [Core 错误](../packages/dougong/src/errors/dougong-error.ts)、[Platform 错误码](../packages/platform/src/errors/error-codes.ts)、[Lifetime 指南](../docs/guide/lifetime.md) |
| 配置、构建和开发 | pnpm 工作区、TypeScript、Vite、Vitest、Oxlint、Prettier、Knip、Playwright。包清单的导出派生构建入口、源码路径和分层守卫的公开边界，运行版本统一声明 | [工作区命令](../package.json)、[入口解析](../tooling/packages.mjs)、[运行版本](../tooling/runtime-baseline.mjs)、[CI](../.github/workflows/ci.yml) |
| 发行与外部验证 | 打包消费者提供模块与环境类型配置。声明守卫按它检查全部发行声明，临时消费者运行实际 tarball。发布测试在临时仓库运行 | [消费者配置](../tooling/consumer/tsconfig.json)、[声明守卫](../tooling/architecture/declaration-surface.mjs)、[消费者](../tooling/consumer/check-consumer.mjs) |

修改业务概念时，从所有权表定位写入者，从依赖表查看已有调用，从架构守卫确认允许的方向。改动公开契约时，同批更新对外文档、类型断言、已构建入口检查和实际消费者。日常进展见[治理记录](./architecture-governance.md)，取舍见[架构决策](./architecture-decisions.md)。

## 并行修改的边界

Core 的依赖改动从 `composition` 开始，涉及安装顺序或退出时由 `execution` 和 `lifetime` 的行为用例覆盖。Platform 的交付改动从 Artifact、准入或激活的责任目录开始，通过公开 Host 路径验证实际提交。Reactive 的信号与结构适配器可以在包内独立演进，由示例验证真实 Core 生命周期组合。

共享协议归 `shared/runtime-primitives`，发布清单和运行版本分别归包的 `package.json` 和 `tooling/runtime-baseline.mjs`。改动跨越这些边界时，生成检查、层级守卫、发行声明和打包消费可以发现漏迁移的下游。相同所有权或契约的修改在同一个变更中完成。
