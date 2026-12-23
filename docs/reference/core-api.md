# Core API 参考

`dougong/contracts` 公开契约，`dougong` 公开插件装配与执行协议，`dougong/advanced` 公开适配器工具。设计理由见[架构](./architecture.md)。

## 公开导出

契约从表中标注的子入口导入，其余各行从 `dougong` 导入。

| 责任 | 导出 |
| --- | --- |
| `dougong/contracts` | `service`, `extensionPoint`, `event`, `optional`, `ContractKind`, `ContractValue`, `Service`, `ExtensionPoint`, `Event`, `OptionalService`, `Requirement` |
| 插件 / Plugins | `definePlugin`, `describePlugin`, `PluginDescriptor`, `PluginConfigurationDescriptor`, `PluginContractDescriptor`, `PluginDescriptionOptions`, `Plugin`, `PluginAuthoring`, `AnyPlugin`, `PluginContext`, `Requirements`, `Provisions`, `ResolvedRequirement`, `ResolvedRequirements`, `ProvidedServices`, `InstanceMetadata` |
| 安装与计划 / Installation and planning | `ChangeSet`, `Group`, `Installation`, `InstallationDeclaration`, `InstallationOrigin`, `Plan`, `PlanReport`, `BindingReport`, `InstallationImpact`, `PlanOperation`, `DeclarationSnapshot`, `captureConfiguration`, `ConfigurationValue`, `ReadonlyConfiguration` |
| 运行 / Execution | `createHost`, `Host`, `HostOptions`, `HostLogRecord`, `ApplyResult`, `HostStatus`, `InstallationState` |
| 资源 / Resources | `LifetimeContext`, `ChildLifetime`, `Task`, `Cleanup`, `BackgroundTask`, `LifetimePhase`, `LifetimeSnapshot`, `UnresolvedObligation`, `Resource`, `Awaitable`, `observe`, `Observer`, `Readable` |
| 事件与贡献 / Events and contributions | `Contribution`, `ContributionEntry`, `ContributionLease`, `ContributionView`, `retainContributions`, `RetainedContributions`, `RetainedContribution`, `ContributionOperations`, `EventListener`, `EventArguments`, `EventOperations` |
| 观察与错误 / Observation and errors | `HostSnapshot`, `InstallationSnapshot`, `GroupSnapshot`, `InstanceSnapshot`, `SnapshotView`, `Logger`, `DougongError`, `ConfigurationValidationError`, `RecordedFailure`, `isCancellationReason`, `isRestoredCancellation`, `ErrorSnapshot`, `ErrorDetails` |

## 契约

独立定义契约时只需从 `dougong/contracts` 导入。入口支持纯 ES2022，不初始化执行系统。[运行环境](../guide/getting-started.md#运行环境)

契约身份由令牌的 `kind` 与 `id` 决定。另一个 Realm 或模块副本创建的令牌同样可以声明、提供和借用。Service、Event、ExtensionPoint 各自构成命名空间，可以使用相同的 `id`。

`optional(service)` 返回冻结的依赖声明，包含 `kind: "optional"` 和原 Service 的 `id`。它仍在 Service 命名空间中查找提供者，只在消费端允许缺省。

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
| `onError(error)` | 接收无法返回给调用者的错误；它失败时，原错误与报告失败一起交给 `log` |
| `shutdownDeadline`、`restorationDeadline` | 两个独立的 `ScheduleDeadline` 回调，见[执行和结果](../guide/transactions.md#execution) |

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

`installation(id)` 与 `group(id)` 只查询已提交声明。Group 公开 `id` 与 `parentId`。Installation 是冻结的身份句柄，`{ ...installation }` 和 JSON 序列化只读取身份字段 `id`、`groupId`。

`installation.status` 和 `installation.origin` 是实时只读属性。需要保存状态时，请显式读取这两个属性或使用 `host.diagnostics.get().installations` 中的已提交快照。规划失败或执行取消也能让未提交的句柄从 `pending` 变成 `removed`，此时 Host 修订号可以保持不变。

`host.use(token, callback)` 借用当前已提交的 Service，返回 `Promise<Awaited<Result>>`。`host.useSync(token, callback)` 同步返回结果或抛出异常。两者在可选 Service 缺少提供者时都传入 `undefined`。`useSync` 回调若返回 Promise 或 thenable，会同步抛出 `TypeError`。已借用的提供者保持忙碌直到该结果落定。若结果最终被拒绝，Host 会将失败原因交给错误报告端口。

`host.contributions(point)` 返回贡献视图。`apply`、`start`、`stop` 成功时返回不可变的 `ApplyResult`（`stateRevision` 与 `affectedInstallations`），失败时拒绝。标准 `[Symbol.asyncDispose]` 调用 `stop`。

Host 状态为 `stopped`、`starting`、`running`、`changing`、`stopping`、`quarantined`。`quarantined` 是终态，见[隔离后的应用处理](../guide/transactions.md#quarantine)。

## Plan 与报告 {#plan-report}

`PlanReport` 可序列化，不含模块、函数、配置载荷或运行对象：

| 字段 | 内容 |
| --- | --- |
| `operations` | 每项 `PlanOperation`；安装类操作带前后 `DeclarationSnapshot`，`configure` 与 `replace` 分开表示 |
| `bindings.before/after` | 变更前后各自完整且有序的 `BindingReport` 列表 |
| `impact` | 每个受影响安装一项 `InstallationImpact`：`installed`、`updated`、`removed`，或带 `services` 的间接重启 `providerChanged` |
| `candidates` | `action` 为 `prepare`（运行中，按 setup 顺序列出）或 `declare`（停止态，按操作顺序列出），附安装 ID 与来源 |
| `stopOrder` | 原有安装的停止顺序 |

`DeclarationSnapshot.plugin` 是冻结的 `PluginContractDescriptor`（`name`、`requires`、`provides`），Host 快照使用同一份描述。`BindingReport` 中 `optional: false` 的 `provider` 必为字符串，只有可选依赖可能缺少提供者。

列表按 setup 顺序排列：提供者在消费者之前，其余保持声明顺序。同一安装内按服务需求的声明顺序排列。同一安装的服务 ID、可选性和提供者都未变时，绑定行即使换了位置也保留对象身份。所有绑定及顺序都未变时，复用整个列表。提交后，`host.diagnostics.get().bindings` 与 Plan 的 `bindings.after` 是同一对象。

`plan.revisionSignal` 在下一次提交时以 `PLAN_STALE` 中止，Host 隔离时以 `HOST_QUARANTINED` 中止，供依赖该基线的工作观察。只改变 Group 的 Plan 复用已提交的安装图，推进修订而不重启 Instance。

## 贡献与事件

反复读取时，保留 `host.contributions(point)` 返回的视图即可。贡献全部撤回、Host 停止和重启后，视图仍跟踪同一个契约 ID。多次调用可能返回不同的视图句柄，请用 `get()` 返回的快照和条目引用判断变化。插件的依赖视图随 Lifetime 关闭，只有实际订阅才会为它登记清理。

`ContributionView<T>`：

- `get()` 返回按发布顺序排列的冻结 `ContributionEntry` 数组，每项是贡献方 `installation` 与 `key`。同一次发布保持条目引用稳定。更新发布、撤回后重新加入或重建实例都会生成新条目，邻项变化不影响该引用。直接用 `Object.is` 相等的值更新不会触发发布。条目的副本仍能按位置借用当前值，复制会丢失发布身份。
- `use(entry, callback)` 借用当前发布值直到回调结果落定，返回 `Promise<Awaited<Result>>`。贡献不可借用时以 `CONTRIBUTION_UNAVAILABLE` 拒绝。
- `retain(entry)` 在活动视图上同步取得冻结的 `ContributionLease`。条目未发布、已撤回或提供方已封闭时返回 `undefined`。`lease.entry` 指向借用时的发布条目，`lease.value` 保留同次发布的值引用。调用 `[Symbol.dispose]()` 归还后，读取 `value` 抛出 `LIFETIME_DISPOSED`。
- `subscribe(listener)` 与 Host 快照同一协议。

Host 变更期间，未受影响的所有者更新贡献时，新值随下一次贡献快照发布。此前 `use` 和 `retain` 读取上次发布的值。单独的 `Contribution.update` 不推进 `host.stateRevision`。Host 隔离和视图封闭有不同的错误语义，见[隔离处置](../guide/transactions.md#quarantine)。

`retainContributions(view, select, onChange)` 让多个读者共享一组租约。两个回调都必须提供并同步完成。`select` 接收冻结的 `RetainedContribution` 数组（`entry`、`value`），按所需顺序返回其中互不重复的项。`RetainedContributions.get()` 在下一次来源通知前返回同一数组。

来源的 `get()` 必须同步返回条目数组，并在无变更时返回同一快照。读者将快照里的条目原样传给来源的 `retain`，因此来源可以按发布对象的身份索引值。租约的 `entry` 必须与实际借用的发布条目是同一对象。构建选择期间若借到另一版条目或来源快照被替换，读者归还租约并抛出 `CONTRIBUTION_UNAVAILABLE`。批量推迟通知时也会核对快照。

自定义来源也遵循同步契约。首次读取或复核时若用 Promise 代替快照，读者会归还已借租约并抛出 `TypeError`。即使来源忽略订阅回调的返回值，读者也会检查 `onChange`，异步结果会在通知时同步报错。

未选项在选择结束时失效。来源通知或关闭句柄时，整组旧条目在归还第一份租约前失效，包括 `select` 正在读取的条目。失效后仍可读 `entry`、`entry.installation` 和 `entry.key`，读取 `value` 会抛出 `LIFETIME_DISPOSED`。发生选择错误时也会归还所有借用。多个释放错误合并为 `AggregateError`。来源通知的 `onChange` 在旧租约成功归还后同步运行。更换来源前先关闭原句柄。

`ContributionOperations.add(point, key, value, lifetime?)` 登记贡献，`EventOperations.on(event, listener, lifetime?)` 登记监听，`emit` 等待所有监听结束并汇总失败，见[编写插件](../guide/writing-plugins.md)。`EventListener` 与 `EventArguments` 描述监听签名。

## 诊断与观察

Host 有两个 `SnapshotView`。`get()` 读取稳定快照，`subscribe()` 接收无载荷、不重放的失效通知，返回标准 Disposable。未变化的部分保持对象身份。

| 视图 | 快照内容 | 何时变化 |
| --- | --- | --- |
| `host.diagnostics` | `HostSnapshot`：名称、状态、修订、`installations`（`InstallationSnapshot`）、`groups`（`GroupSnapshot`）、`bindings` 与 `error` | 提交、状态转换，以及隔离后记录新的失败 |
| `host.instances` | `InstanceSnapshot` 列表：Host 仍拥有的每个 Instance 的安装 ID、代次与 `LifetimeSnapshot` | 任务、借用、子 Lifetime 等资源登记或释放 |

`host.instances` 按创建顺序排列，也包含准备中和正在退出的代次。一个 Instance 的全部释放义务结束后才离开列表。

订阅回调必须同步完成：公开类型拒绝返回 Promise 或 thenable 的回调，运行时也会检查。订阅者失败交给发布者的错误报告函数；报告函数也失败时，两项错误合并为 `AggregateError`，通过独立的拒绝态 Promise 报告，不影响已确定的业务结果。

插件通过 `context.logger` 的四个同步方法（`Logger`）写日志，Host 把它们投递给 `HostOptions.log`。

## 错误与取消 {#errors}

提供同步 `log` 回调后，插件日志才有输出。使用 `onError` 或 `log` 接收后台错误。没有配置接收方或报告过程最终失败时，运行时会收到独立的未处理 Promise 拒绝。根据运行时策略，这可能导致进程退出。

`createCancellation(...parents)` 创建冻结的 `CancellationSource`。所有者保留 `abort(reason?)`，只向操作传递只读的 `signal`（`CancellationSignal`）。首次取消生效，创建时已经取消的父信号也参与这一规则。省略原因或传入 `undefined` 时，库创建名为 `AbortError` 的冻结 `Error`。取消会解除全部父订阅。工作正常完成时释放取消源即可断开父订阅，操作本身不会因此取消。

组合信号、向 Host 提交命令、启动 Lifetime 任务或调用 `SerialQueue.run`、`waitForResult` 时，请使用同一份 Core 创建的信号。原生 `AbortSignal`、代理和其他 Core 副本创建的信号都无效。`createCancellation`、`SerialQueue.run` 和 `waitForResult` 同步抛出 `TypeError`。Host 在命令入队前同步检查信号，因信号无效而失败的 `apply` 不消耗 Plan。`host.plan` 和 `lifetime.run` 以 `TypeError` 拒绝。信号无效时可用原 ChangeSet 重新规划。有效信号取消规划时，即使提交前已取消，也会消耗 ChangeSet 并退役本次新增的安装。

所有可达信号都先收到同一原因，再开始通知监听器。即使多条路径通向同一信号，回调中取消另一个父信号也不会改写结果。

`signal.aborted` 和 `signal.reason` 来自同一次取消。`signal.throwIfAborted()` 抛出原始原因。`signal.onAbort(listener)` 返回 `Disposable`，同步传递一次原因。已取消时注册会立即调用，异常直接传给注册方。分发期间，单个监听器抛错不会阻断其他监听器或清理流程，异常由独立的拒绝态 Promise 报告。监听器必须同步完成。参见[原生 I/O](../guide/lifetime.md#native-io)。

`DougongError` 与错误码见[错误码](./errors.md)。`ErrorDetails` 给出 outcome、phase、stateRevision，以及可选的安装、契约、依赖路径和影响范围。使用标准 `Error.isError(value)` 识别原生错误，包括其他 Realm 中的错误。需要在应用源码中直接调用时，TypeScript 5.9 可在 `lib` 中加入 `ESNext.Error`。

`isCancellationReason(signal, error)` 判断错误是否由该信号取消，规则见[取消原因](../guide/lifetime.md#cancellation)。`isRestoredCancellation(signal, error)` 判断该信号取消的事务是否已恢复旧状态，见[执行和结果](../guide/transactions.md#execution)。

## 高级组合原语

`dougong/advanced` 供适配器与领域扩展使用，不暴露 Engine 或可变注册表。

| 原语 | 职责 |
| --- | --- |
| `SnapshotPublisher` | 失效后按需读取。若读取时再次失效，会丢弃过期值或异常，仍以上次成功发布的快照为输入，直到一次读取期间没有再失效 |
| `batchSnapshotNotifications` | 在一个同步回调中合并发布，回调结束后统一投递 |
| `SerialQueue` | 顺序执行操作。`run(operation, signal)` 返回 `Promise<Awaited<T>>`，信号可撤回仍在排队的操作；`settled()` 等待此前提交的操作 |
| `capturePlainRecord` | 捕获普通记录的自有数据字段 |
| `recordFields<T>()(...keys)` | 从声明类型建立穷尽的字段集合，供 `capturePlainRecord` 使用；遗漏或多余字段在编译期报错 |
| `captureSynchronousDisposer(handle, missing)` | 捕获登记句柄的同步释放方法，返回无参数释放函数。用 Promise 代替句柄会同步报错。登记若在稍后成功，框架会自动释放迟到的句柄 |
| `assertSynchronous(value, message)` | 拒绝异步返回值并观察其结果，避免未处理拒绝 |
| `synchronousValues(values, message)` | 从同步可迭代对象取得迭代器，仅读取一次原始 `next` 方法。异步迭代步骤会报错，提前关闭也遵循这一规则。迭代器产出的值本身可以是 Promise。 |
| `walkDependencies(roots, dependencies, events)` | 对同步可迭代对象做深度优先遍历，调用 `enter`、`leave`，回边调用 `cycle(path)`。每个迭代器只取一次 `next` 方法。异步迭代步骤或非对象返回值会在访问相应根节点或依赖前抛出 `TypeError`。访问回调抛错时，按从内到外的顺序关闭迭代器，保留原始错误 |
| `captureDataArray(input, label)` | 冻结稠密数组的浅拷贝，空位抛出带下标的 TypeError |
| `isTrimmedText(value)` | 非空且首尾无空白的字符串，是各层共用的身份文本规则 |
| `capturePluginDeclaration(input)` | 从未知输入捕获并验证 `AnyPlugin`，不执行 setup 或 schema |
| `freezeAbortReason(error?)` | 冻结新建的取消原因并清除调用栈。无参数时创建 `AbortError`，类型为 `Readonly<Error>`。显式传入 `T extends Error` 时返回 `Readonly<T>` |
| `waitForResult(signal, start)` | 以独立的操作信号运行 `start`；父信号取消时以其原因拒绝，原操作继续负责清理 |

## 声明描述

`describePlugin(plugin, { jsonSchemaTarget })` 从同一声明投影 `PluginDescriptor`，供文档、UI 与代理读取，不执行 setup 或验证器。`PluginConfigurationDescriptor.status` 为 `schemaAbsent`、`unavailable`（有验证器但无 JSON Schema 出口）或 `available`（Standard JSON Schema 出口），默认 target 为 `draft-2020-12`。`schemaAbsent` 不说明是否需要配置。`PluginDescriptor.requires` 区分 Service 与 ExtensionPoint，只有 Service 可能是 `optional`。
