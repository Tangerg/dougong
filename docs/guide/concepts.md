# 核心概念

每个事实只有一个所有者，其他对象保存引用或生成只读投影。

| 概念 | 负责的事实 |
| --- | --- |
| Service | 一个稳定身份下的单一能力协议 |
| ExtensionPoint | 开放集合的贡献协议，排序与选择归读取方 |
| Event | 一次瞬时广播的载荷协议；emit 等待监听完成 |
| Plugin | 配置 schema、依赖声明、提供声明与 setup |
| Installation | 稳定的安装身份；状态与来源是 Engine 的只读投影 |
| Instance | 一次 setup 运行产生的服务与 Lifetime |
| ChangeSet | 一笔尚未规划的声明意图 |
| Plan | 基于特定 `stateRevision` 的不可变执行计划 |
| Engine | 已提交的声明、配置、来源、绑定、代次与转换 |
| Lifetime | 资源、子树、任务、获取和使用中的义务 |
| Catalog | 可用的不可变 Artifact |
| Registration | 用户选择的 Artifact |

插件声明 `requires: { storage: STORAGE }` 后，setup 通过 `context.dependencies.storage` 使用已绑定的服务。`lifetime`、`events`、`contributions`、`metadata`、`logger` 是上下文中各自职责的入口，不与依赖别名共用同一层。

必需的 Service 按拓扑装配，`optional(service)` 在没有提供者时为 `undefined`。替换提供者会重建受影响的消费者，使每个代次内的引用保持稳定。

Group 表达安装归属与批量移除，Lifetime 表达运行资源的所有权，两者不能互相替代。Host 与 Platform 的诊断都是派生视图；通知次数和任务计数不产生第二个状态版本。
