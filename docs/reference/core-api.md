# Core API 参考

主包 `dougong` 是实际内核。本页记录公开协议；用法见各篇指南，设计理由见[架构与设计理由](./architecture.md)。

## 公开导出

| 责任 | 导出 |
| --- | --- |
| 契约 / Contracts | `service`, `extensionPoint`, `event`, `optional`, `ContractKind`, `ContractValue`, `Service`, `ExtensionPoint`, `Event`, `OptionalService`, `Requirement` |
| 插件 / Plugins | `definePlugin`, `describePlugin`, `PluginDescriptor`, `PluginConfigurationDescriptor`, `PluginContractDescriptor`, `PluginDescriptionOptions`, `Plugin`, `PluginAuthoring`, `AnyPlugin`, `PluginContext`, `Requirements`, `Provisions`, `ResolvedRequirement`, `ResolvedRequirements`, `ProvidedServices`, `InstanceMetadata` |
| 安装与计划 / Installation and planning | `ChangeSet`, `Group`, `Installation`, `InstallationDeclaration`, `InstallationOrigin`, `Plan`, `PlanReport`, `BindingReport`, `InstallationImpact`, `PlanOperation`, `DeclarationSnapshot`, `captureConfiguration`, `ConfigurationValue`, `ReadonlyConfiguration` |
| 运行 / Execution | `createHost`, `Host`, `HostOptions`, `HostLogRecord`, `ApplyResult`, `HostStatus`, `InstallationState` |
| 资源 / Resources | `LifetimeContext`, `ChildLifetime`, `Task`, `Cleanup`, `BackgroundTask`, `LifetimePhase`, `LifetimeSnapshot`, `UnresolvedObligation`, `Resource`, `Awaitable`, `disposeSymbol`, `asyncDisposeSymbol` |
| 事件与贡献 / Events and contributions | `Contribution`, `ContributionEntry`, `ContributionLease`, `ContributionView`, `retainContributions`, `RetainedContributions`, `RetainedContribution`, `ContributionOperations`, `EventListener`, `EventArguments`, `EventOperations` |
| 观察与错误 / Observation and errors | `HostSnapshot`, `InstallationSnapshot`, `GroupSnapshot`, `SnapshotView`, `Logger`, `DougongError`, `ConfigurationValidationError`, `RecordedFailure`, `isError`, `isCancellationReason`, `isRestoredCancellation`, `ErrorSnapshot`, `ErrorDetails` |

## 契约

契约身份由令牌的 `kind` 与 `id` 决定，不依赖令牌对象，因此另一个 Realm 或模块副本创建的令牌同样可以声明、提供和借用。Service、Event、ExtensionPoint 各自构成命名空间，可以使用相同的 `id`。

## Plugin 类型

`definePlugin` 返回 `Plugin<Configuration, Requires, Provides, ConfigurationInput>`，编写规则见[编写插件](../guide/writing-plugins.md)。

- 给传入 `definePlugin` 的声明显式标注类型时，使用 `PluginAuthoring<...>`。
- `AnyPlugin` 是类型已擦除的声明边界。加载器用 `dougong/advanced` 的 `capturePluginDeclaration` 从未知输入捕获它，而不是把模块断言成具体的 `Plugin<...>`。
- 上下文适配器可以从 `PluginAuthoring` 用 `Pick` 选取 `name`、`requires`、`provides`，用 `ReturnType` 取得 `setup` 的返回类型，并保留其上的 `NoInfer`。组合好的声明交给 `capturePluginDeclaration`。
- 没有 schema 时，`ConfigurationInput` 必须能赋给 `Configuration`。有 Standard Schema 时，安装接受其输入，`setup` 接收其输出的 `ReadonlyConfiguration<T>` 深只读视图。`captureConfiguration(value)` 按[配置值域](../guide/writing-plugins.md#configuration)捕获并冻结数据。

## Host 与变更

`createHost(options?)` 创建空的 Host，状态为 `stopped`，修订为零。`HostOptions`：

| 选项 | 含义 |
| --- | --- |
| `name` | 非空且首尾无空白的 Host 名称 |
| `log(record)` | 接收 `HostLogRecord`：级别、消息、业务参数，插件日志另带 `instance` |
| `onError(error)` | 接收异步错误报告；它失败时，原错误与报告失败一起交给 `log` |
| `shutdownTimeoutMilliseconds`、`restorationTimeoutMilliseconds` | 等待预算，见[执行和结果](../guide/transactions.md#execution) |

`host.reportError` 是可以直接传递的错误报告函数。Host、ChangeSet 与插件上下文的操作都是独立函数，可以解构或单独传递。

`ChangeSet` 只登记意图：

| 方法 | 行为 |
| --- | --- |
| `install(id, { plugin, configuration?, origin? }, group?)` | 创建具有固定 ID 和分组的 Installation |
| `configure(installation, input)` | 只换配置，保留 Plugin 与来源 |
| `replace(installation, { plugin, configuration?, origin? })` | 换声明，保留身份与分组；省略 `origin` 会清除来源 |
| `remove(installation)` | 移除 Installation |
| `group(id, parent?)`、`removeGroup(group)` | 声明或移除 Group 子树 |

`InstallationDeclaration<P>` 把插件与配置配对。schema 要求输入时必须提供 `configuration`；省略可选配置时 schema 收到 `undefined`。在多个插件之间选择时，把插件和配置放在同一份声明里，TypeScript 会逐个分支检查：

```ts
const declaration: InstallationDeclaration<typeof textPlugin | typeof numberPlugin> = useText
  ? { plugin: textPlugin, configuration: "text" }
  : { plugin: numberPlugin, configuration: 42 };
const installation = change.install("selected", declaration);
```

`configure` 对 `Installation<First | Second>` 要求输入同时满足两个 Plugin。泛型代码可以直接转发 `InstallationDeclaration<P>`，得到 `Installation<P>`。

```ts
const change = host.change();
const group = change.group("workspace");
const installation = change.install("search", { plugin, configuration }, group);
await host.apply(await host.plan(change));
await host.start();

const next = host.change();
next.configure(installation, nextConfiguration);
await host.apply(await host.plan(next));

const remove = host.change();
remove.removeGroup(group);
await host.apply(await host.plan(remove));
await host.stop();
```

`installation(id)` 与 `group(id)` 只查询已提交声明。Installation 公开只读的 `id`、`groupId`、`status`、`origin`；Group 公开 `id` 与 `parentId`。Installation 的 `status` 与 `origin` 只随 `host.stateRevision` 或 `host.status` 变化。

`host.use(token, callback)` 借用当前已提交的 Service，返回 `Promise<Awaited<Result>>`；可选 Service 在没有提供者时传入 `undefined`。`host.contributions(point)` 返回贡献视图。`apply`、`start`、`stop` 成功时返回不可变的 `ApplyResult`（`stateRevision` 与 `affectedInstallations`），失败时拒绝。标准 `[Symbol.asyncDispose]` 调用 `stop`。

Host 状态为 `stopped`、`starting`、`running`、`changing`、`stopping`、`quarantined`。`quarantined` 是终态，见[隔离后的应用处理](../guide/transactions.md#quarantine)。

## Plan 与报告 {#plan-report}

`PlanReport` 可序列化，不含模块、函数、配置载荷或运行对象：

| 字段 | 内容 |
| --- | --- |
| `operations` | 每项 `PlanOperation`；安装类操作带前后 `DeclarationSnapshot`，`configure` 与 `replace` 分开表示 |
| `bindings.before/after` | 绑定前后差异，每项是 `BindingReport` |
| `impact` | 每个受影响安装一项 `InstallationImpact`：`installed`、`updated`、`removed`，或带 `services` 的间接重启 `providerChanged` |
| `candidates` | `action` 为 `prepare`（运行中，按依赖层列出）或 `declare`（停止态，按操作顺序列出），附安装 ID 与来源 |
| `stopOrder` | 原有安装的停止顺序 |

`DeclarationSnapshot.plugin` 是冻结的 `PluginContractDescriptor`（`name`、`requires`、`provides`），Host 快照使用同一份描述。`BindingReport` 中 `optional: false` 的 `provider` 必为字符串，只有可选依赖可能缺少提供者。

`plan.revisionSignal` 在下一次提交时以 `PLAN_STALE` 中止，Host 隔离时以 `HOST_QUARANTINED` 中止，供依赖该基线的工作观察。只改变 Group 的 Plan 复用已提交的安装图，推进修订而不重启 Instance。

## 贡献与事件

`ContributionView<T>`：

- `get()` 返回按发布顺序排列的冻结 `ContributionEntry` 数组，每项是贡献方 `installation` 与 `key`。条目是数据，副本指向同一贡献。
- `use(entry, callback)` 借用贡献所有者，返回 `Promise<Awaited<Result>>`。
- `retain(entry)` 返回带 `value` 与 `[Symbol.dispose]` 的冻结 `ContributionLease`，供跨同步渲染持有值；条目未发布、已撤回或提供方已封闭时返回 `undefined`。租约和 `use` 一样让所有者保持忙碌，读者看到条目退出快照时应归还它。归还后读取 `value` 抛出 `LIFETIME_DISPOSED`。
- `subscribe(listener)` 与 Host 快照同一协议。

Host 转换期间，未受影响的所有者更新贡献时，新值随下一次贡献快照发布；此前 `use` 与 `retain` 读取上次发布的值。

`retainContributions(view, select, onChange)` 为多个渲染读者共享一组租约。`select` 接收冻结的 `RetainedContribution` 数组（`installation`、`key`、`value`），按展示顺序返回要保留的项，`RetainedContributions.get()` 返回这些项，源更新前返回同一数组。`onChange` 在旧租约归还后同步运行。关闭句柄归还全部租约；多个归还失败合并为 `AggregateError`。要切换来源，先关闭旧句柄。

`ContributionOperations.add(point, key, value, lifetime?)` 登记贡献，`EventOperations.on(event, listener, lifetime?)` 登记监听，`emit` 等待所有监听结束并汇总失败，见[编写插件](../guide/writing-plugins.md)。`EventListener` 与 `EventArguments` 描述监听签名。

## 诊断与观察

`host.diagnostics` 是 `SnapshotView<HostSnapshot>`：`get()` 读取稳定快照，`subscribe()` 接收无载荷、不重放的失效通知，返回标准 Disposable。未变化的部分保持对象身份。`HostSnapshot` 除状态与修订外含 `installations`（`InstallationSnapshot`）、`groups`（`GroupSnapshot`）、`bindings`、`unresolved` 与 `error`。Lifetime 以 `LifetimeSnapshot` 普通数据呈现。

订阅回调必须同步完成：公开类型拒绝返回 Promise 或 thenable 的回调，运行时也会检查。订阅者失败交给发布者的错误报告函数；报告函数也失败时，两项错误合并为 `AggregateError`，在独立微任务中作为未捕获错误报告，不影响已确定的业务结果。

插件通过 `context.logger` 的四个同步方法（`Logger`）写日志，Host 把它们投递给 `HostOptions.log`。

## 错误与取消 {#errors}

`DougongError` 与错误码见[错误码](./errors.md)。`ErrorDetails` 给出 outcome、phase、stateRevision，以及可选的安装、契约、依赖路径和影响范围。`isError(value)` 识别包括其他 Realm 在内的原生 Error。

`isCancellationReason(signal, error)` 判断错误是否由该信号取消，规则见[取消原因](../guide/lifetime.md#cancellation)。`isRestoredCancellation(signal, error)` 判断该信号取消的事务是否已恢复旧状态，见[执行和结果](../guide/transactions.md#execution)。

## 高级组合原语

`dougong/advanced` 供适配器与领域扩展使用，不暴露 Engine 或可变注册表。

| 原语 | 职责 |
| --- | --- |
| `SnapshotPublisher` | 惰性快照发布者。读取函数接收上次成功的快照，失效后下一次 `get()` 只读取一次 |
| `batchSnapshotNotifications` | 在一个同步回调中合并发布，回调结束后统一投递 |
| `SerialQueue` | 顺序执行操作。`run(operation, signal)` 返回 `Promise<Awaited<T>>`，信号可撤回仍在排队的操作；`settled()` 等待此前提交的操作 |
| `capturePlainRecord` | 捕获普通记录的自有数据字段 |
| `recordFields<T>()(...keys)` | 从声明类型建立穷尽的字段集合，供 `capturePlainRecord` 使用；遗漏或多余字段在编译期报错 |
| `captureSynchronousDisposer(resource, missing)` | 取得资源时保存其同步释放方法，返回无参数释放函数 |
| `assertSynchronous(value, message)` | 拒绝异步返回值并观察其结果，避免未处理拒绝 |
| `walkDependencies(roots, dependencies, events)` | 深度优先遍历，调用 `enter`、`leave`，回边调用 `cycle(path)` |
| `captureDataArray(input, label)` | 冻结稠密数组的浅拷贝，空位抛出带下标的 TypeError |
| `isTrimmedText(value)` | 非空且首尾无空白的字符串，是各层共用的身份文本规则 |
| `capturePluginDeclaration(input)` | 从未知输入捕获并验证 `AnyPlugin`，不执行 setup 或 schema |
| `onAbort(signal, callback)` | 以原始原因同步回调一次，已取消时立即调用；返回解除函数 |
| `freezeAbortReason(error?)` | 冻结新建的取消原因并清除调用栈；省略参数时新建 `AbortError` |
| `waitForResult(signal, start)` | 以独立的操作信号运行 `start`；父信号取消时以其原因拒绝，原操作继续负责清理 |

## 声明描述

`describePlugin(plugin, { jsonSchemaTarget })` 从同一声明投影 `PluginDescriptor`，供文档、UI 与代理读取，不执行 setup 或验证器。`PluginConfigurationDescriptor.status` 为 `schemaAbsent`、`unavailable`（有验证器但无 JSON Schema 出口）或 `available`（Standard JSON Schema 出口），默认 target 为 `draft-2020-12`。`schemaAbsent` 不说明是否需要配置。`PluginDescriptor.requires` 区分 Service 与 ExtensionPoint，只有 Service 可能是 `optional`。
