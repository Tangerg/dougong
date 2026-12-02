# Core API 参考

主包 `dougong` 是实际内核；默认导出面只有一个明确的运行模型。本页记录公开协议；边界、取舍与禁止事项的理由见[架构与设计理由](./architecture.md)，执行与故障处置见[计划与执行](../guide/transactions.md)。

## 公开导出

| 责任 | 导出 |
| --- | --- |
| 契约 / Contracts | `service`, `extensionPoint`, `event`, `optional`, `ContractKind`, `ContractValue`, `Service`, `ExtensionPoint`, `Event`, `OptionalService`, `Requirement` |
| 插件 / Plugins | `definePlugin`, `describePlugin`, `PluginDescriptor`, `PluginConfigurationDescriptor`, `PluginDescriptionOptions`, `Plugin`, `PluginAuthoring`, `AnyPlugin`, `PluginContext`, `Requirements`, `Provisions`, `ResolvedRequirement`, `ResolvedRequirements`, `ProvidedServices`, `InstanceMetadata` |
| 安装与计划 / Installation and planning | `ChangeSet`, `Group`, `Installation`, `InstallationOptions`, `InstallationArguments`, `InstallationUpdate`, `InstallationOrigin`, `InitialInstallation`, `Plan`, `PlanReport`, `BindingReport`, `ImpactReason`, `PlanOperation`, `DeclarationSnapshot`, `captureConfiguration`, `ConfigurationValue` |
| 运行 / Execution | `createHost`, `Host`, `HostOptions`, `ApplyResult`, `HostStatus`, `InstallationState` |
| 资源 / Resources | `createResourceAuthority`, `ResourceAuthority`, `LifetimeContext`, `ChildLifetime`, `LifetimeOwnership`, `Task`, `Cleanup`, `BackgroundTask`, `LifetimePhase`, `LifetimeSnapshot`, `UnresolvedObligation`, `Disposable`, `AsyncDisposable`, `Resource`, `Awaitable`, `ResolvedValue`, `disposeSymbol`, `asyncDisposeSymbol` |
| 事件与贡献 / Events and contributions | `Contribution`, `ContributionLease`, `ContributionView`, `ContributionOperations`, `EventListener`, `EventArguments`, `EventOperations` |
| 观察与错误 / Observation and errors | `HostSnapshot`, `InstallationSnapshot`, `GroupSnapshot`, `SnapshotView`, `isLogger`, `Logger`, `DougongError`, `ConfigurationValidationError`, `RecordedFailure`, `isError`, `isCancellationReason`, `isRestoredCancellation`, `ErrorSnapshot`, `ErrorDetails` |

多个渲染读者可以共用 `retainContributions(view, select, onChange)` 返回的 `RetainedContributions`。读取时，选择函数按展示顺序返回要保留的 ID。源更新前多次读取会得到同一个数组。`onChange` 作为源的快照订阅者，在已持有的租约归还后运行，必须同步完成；它的失败与其他订阅者一样由源报告。关闭句柄会归还选中的全部租约，并释放对源和选择函数的引用。

插件上下文的 `LifetimeContext` 只授予工作与资源登记能力；`child(label)` 返回可以提前释放的 `ChildLifetime`。关闭整个 Instance 始终经过 Engine。

`LifetimeContext.track(start)` 同步调用 `start(signal)`，返回原 Promise 及其操作方法。退出会取消该信号，并在普通资源清理前等待操作结算。操作失败由调用方接收。

`LifetimeContext.acquire(factory)` 返回的 Promise 以冻结的 `{ resource }` 回执完成；解构即可取得实际被接管的资源。

契约身份取自令牌自身的数据字段。来自另一个 JavaScript Realm 的令牌，可凭相同的 `kind` 和 `id` 声明服务提供、声明依赖和借用服务。

## Plugin 声明

`Plugin<Configuration, Requires, Provides, ConfigurationInput>` 将实际 `requires`、`provides` 与 `setup` 配对。非空映射要求对应声明字段存在；回调不能反向推导出未声明依赖或提供项。声明映射只接受有限、确定且必填的字符串键，`provides` 内的单个 Service 令牌也不能独立取联合分支。需要动态选择时先构造完整 Plugin，再选择分支。可选 Service 用 `optional(token)` 声明，不把别名本身写成可选字段。

没有 `configuration` schema 时，`ConfigurationInput` 必须能直接赋给 `Configuration`；常规用法只给出同一个配置类型。输入输出不兼容时，`configuration` 必须是真实的 Standard Schema，安装接受其输入，`setup` 接受其输出的深只读视图。显式 `Plugin<...>` 注解与 `definePlugin` 的检查一致，不能通过结构注解绕过这些关联。

`AnyPlugin` 表示类型已擦除的声明边界，不证明配置或 Service 的具体类型。加载器从未知数据进入 Core 时使用 `dougong/advanced` 的 `capturePluginDeclaration`，不会把未知模块断言成一个具体的 `Plugin<...>`。

`PluginAuthoring<Configuration, Requires, Provides, ConfigurationInput>` is the unbranded declaration accepted by `definePlugin`. Context adapters can derive their authoring fields with `Pick<PluginAuthoring<void, Requires, Provides>, "name" | "requires" | "provides">` and their setup result with `ReturnType<PluginAuthoring<void, Requires, Provides>["setup"]>`, then pass the composed Core declaration to `capturePluginDeclaration`. Keep `NoInfer` on callback dependency and provision types so setup cannot invent undeclared contracts. The adapter owns its added context; Core continues to own declaration capture, graph transitions and Lifetime shutdown. It must not cast a callback requiring extra context directly to `Plugin`.

## Host 与安装

`start(signal?)` 与 `apply(plan, signal?)` 可取消验证或候选准备。执行前取消不消费 Plan；执行中取消须等待候选清理与恢复，结果区分 `restored` 与 `quarantined`，不会只提前结束外层 Promise。提交后的取消不改写结果。执行期间 `stop()` 与标准异步释放仍拒绝 busy，以防回调等待自己；应用持有并取消原请求信号。完整语义见[执行和结果](../guide/transactions.md#执行和结果)。

`HostOptions` 必须提供 `resourceAuthority`：在装配入口用 `createResourceAuthority()` 创建一次，同一资源域中的所有 Host（包括独立 Core 副本）共享它。其余选项包含 `name`、初始 `installations`、初始 `groups`、日志与错误报告端口。可选的 `shutdownTimeoutMilliseconds` 约束每个 Lifetime 的退出等待，`restorationTimeoutMilliseconds` 约束失败后重建旧声明的准备阶段；两者不互相回退，不限制正常启动。每个 Installation ID 在 Host 中唯一，Group ID 也是应用声明的稳定身份。

`createHost` 按初始列表中的每个 Plugin 推断其配置输入；异构列表也保留各自的配对。`InitialInstallation<typeof plugin>` 和 `InstallationOptions<typeof plugin>` 从同一 Plugin 类型派生配置要求。输入允许 `undefined` 时可以省略配置，包括 `void`、可选输入与 schema 默认值；否则必须提供配置。schema 转换后的输出只供 setup 使用，安装声明仍须提供转换前的输入。配置不能反向扩宽 Plugin 类型来通过检查。

`setup` 接收配置输出的深只读视图：记录字段、嵌套对象、数组与元组都不能修改。调用方仍可提供普通可变输入；Core 捕获输入和验证后的输出，Plugin 不获得这些数据的写权限。schema 的输入与原始输出类型保持各自含义，无 schema 的显式配置类型也遵守同一只读规则。类型保留普通 interface、联合与可选字段；有限数值、稠密数组和普通数据对象等要求仍由运行时捕获边界校验。

`ChangeSet.install` 保留同样的 Plugin 与输入关联。`InstallationArguments<First | Second>` 分发完整的 `[plugin, options]` 元组，`InitialInstallation` 从这条规则投影初始声明。联合 Plugin 与独立选择的配置会被拒绝，`void` 分支也不能掩盖另一个分支必填的输入。在多个 Plugin 中选择时，应保留完整配对：

```ts
const declaration: InstallationArguments<typeof textPlugin | typeof numberPlugin> = useText
  ? [textPlugin, { id: "selected", configuration: "text" }]
  : [numberPlugin, { id: "selected", configuration: 42 }];
const installation = change.install(...declaration);
```

返回的 `Installation<First | Second>` 无法确定实际安装的分支，因此仅更新配置时，输入必须同时满足所有可能分支。替换 Plugin 时，配置与新 Plugin 保持配对；只有新 Plugin 能接受全部可能的旧输入时，才可以省略配置并继承已捕获的输入，否则必须显式提供配置。替换为无配置 Plugin 时，使用 `configuration: undefined` 明确清空可能存在的旧输入。一个 Plugin 自身声明的输入联合类型（例如 `string | number`）仍然接受其声明的每一种输入。

安装边界要求 `definePlugin` 或明确的 `Plugin<...>` 注解建立作者合同；未注解的原始对象不会被自动视为 `AnyPlugin`。完整合同的类型证明同时保留 schema 输入的不变性，防止相同输出使较窄输入自动宽化。展开声明后修改契约，必须重新 `definePlugin`；移除 schema 或扩展 provides 不能继续借用旧证明。证明只存在于类型层，不给 Plugin 增加运行字段。未知模块通过 `capturePluginDeclaration` 进入明确擦除类型的动态边界。

`install` 的显式类型参数现在描述完整参数元组：`install<InstallationArguments<typeof plugin>>(plugin, options)`；原有 `install<typeof plugin>` 形式已经移除。普通调用继续自动推断类型，无须显式参数。

`update` 分别推断 Installation 的 Plugin 合同与本次完整更新值，实际替换声明也必须通过同一作者检查，不能因目标 Installation 的较宽类型而跳过。显式形式为 `update<Declaration, Update>`；原有单一类型参数形式已移除。普通调用保留自动推断与配置、替换分支的关联。

需要传递安装命令时，直接保存 `const install = change.install`，可保留完整签名与已有绑定。针对已知 Plugin 集合的包装函数可以接收 `InstallationArguments<First | Second>` 并展开调用。TypeScript 5.9.3 无法证明任意泛型 `P` 的 `InstallationArguments<P>` 在再次展开后仍保留关联，因此这种泛型装饰器不能直接转发；将它宽化为 `AnyPlugin` 会丢失输入契约。

保存带类型的 Host 选项时，可用 `HostOptions<readonly [typeof firstPlugin, typeof secondPlugin]>` 描述异构列表。显式使用 `AnyPlugin` 或不带类型参数的 `HostOptions` 会擦除具体输入类型，适用于动态加载边界；未知配置仍经过原有的数据捕获与 schema 验证，不增加独立的配置状态。

```ts
const change = host.change();
const group = change.group("workspace");
const installation = change.install(plugin, { id: "search", group, configuration });
await host.apply(await host.plan(change));
await host.start();

const next = host.change();
next.update(installation, { configuration: nextConfiguration });
const plan = await host.plan(next);
await host.apply(plan);

const remove = host.change();
remove.removeGroup(group);
await host.apply(await host.plan(remove));
await host.stop();
```

`installation(id)` 与 `group(id)` 只查询已提交声明。Installation 公开只读的 `id`、`groupId`、`status` 与 `origin`；Group 公开 `id` 与 `parentId`。所有变更由 ChangeSet 表达。`InstallationUpdate` 更新配置，或替换 Plugin 并携带配置与来源。

`host.use(token, callback)` 借用当前已提交 Service，对于回调的结果类型 `Result` 返回 `Promise<ResolvedValue<Awaited<Result>>>`；成功时解构冻结回执的 `value`，失败时接收原拒绝原因。`host.contributions(token)` 提供贡献视图。`host.diagnostics.get()` 读取稳定的 Host 快照，`host.diagnostics.subscribe()` 观察其失效通知；`explain(id)` 查询指定安装的服务绑定。标准 `[Symbol.asyncDispose]` 加入 stop。

## 执行与诊断

Host 状态为 `stopped`、`starting`、`running`、`changing`、`stopping`、`quarantined`。隔离是整个 Host 的终止状态，不提供原地恢复；操作边界与替换前提见[隔离后的应用处理](../guide/transactions.md#quarantine)。`Plan.report` 可序列化，不包含模块、函数、真实配置载荷或可变运行对象。`HostSnapshot` 中 Lifetime 也是普通数据快照。

订阅统一 `get/subscribe`，不重放，使用标准 Disposable 取消。`ContributionView.use(id, callback)` 借用贡献所有者，同样返回 `Promise<ResolvedValue<Awaited<Result>>>`；`get()` 仅给出冻结的有序 ID 数组；调用处理函数通过 `use`。需要跨同步渲染持有值的读取方调用 `retain(id)`，得到带 `value` 与 `[Symbol.dispose]` 的冻结 `ContributionLease`；ID 未发布时抛出 `CONTRIBUTION_UNAVAILABLE`。租约与未完成的 `use` 一样让所有者保持忙碌：影响该所有者的 Host 变更以 `HOST_BUSY` 拒绝，显式释放子 Lifetime 会立即撤回子树，再等待未归还的租约。读者观察到贡献退出快照时应归还租约。租约是控制句柄，不能用 `lifetime.use` 认领。`EventOperations.on/emit` 支持同步或异步监听，emit 等待所有监听结果并汇总失败；每次监听调用借用其所有者。`ContributionOperations.add` 登记带 owner 的贡献。

`SnapshotView.subscribe` 与 `batchSnapshotNotifications` 的回调必须同步完成。公开类型拒绝直接返回 Promise、PromiseLike、可能带有可调用 `then` 的对象，以及包含这些异步分支的联合结果；普通同步返回值与包含 Promise 的数据对象仍然允许。动态输入或已经被上游声明为 `() => void` 的回调仍由运行时校验，已经开始的异步续体无法撤回。需要后台工作时，在同步通知中显式调用 `Lifetime.spawn`。

`SnapshotPublisher` 的错误报告函数也必须同步完成，并且只执行报告副作用，不返回业务结果。若简写回调意外返回 `Array.push` 的计数，改用不返回值的代码块，例如 `error => { errors.push(error); }`。同步抛出的报告错误会与原订阅错误一起保留；动态输入仍经过运行时同步校验。

`batchSnapshotNotifications(operation, reportNotificationFailure?)` 可显式指定通知的终端错误边界。订阅者及其错误报告函数都失败时，该边界接收包含两个原始错误的 `AggregateError`，不改变 `operation` 的结果；操作体自己的异常仍由调用者接收。省略第二参数会继承当前边界，完全没有边界时仍向直接调用者同步抛出通知错误。合并通知保留首次入队时的边界；嵌套批次返回或后续重复失效不能转移这项责任。订阅者和报告函数触发的新通知继承正在投递的通知边界。

终端报告函数也必须同步完成且不返回业务结果。它自身失败时，两个阶段的错误通过独立微任务作为未捕获错误报告，不覆盖已经确定的业务结果。通知仍然同步投递，相关快照仍然原子可见。Core 和 Platform 在自己的发布与取消边界绑定既有 `onError` 或 logger 通道；真正的发布、资源清理和执行失败仍遵守原来的拒绝与隔离规则。

`ErrorDetails` 给出 outcome、phase、stateRevision 和可选的安装、契约、依赖路径与影响范围。`RecordedFailure` 是有界脱离资源图的诊断投影；原始拒绝的 cause 仍由直接调用者接收。

`isCancellationReason` 按原生信号的取消原因身份分类，不把任意同名错误视为取消；带有同一原因的 `AbortError.cause` 数据属性也可建立因果。完整契约见[生命周期与资源](../guide/lifetime.md)。

`isRestoredCancellation(signal, error)` recognizes only a `TRANSITION_FAILED` receipt with the original transaction's `restored` outcome and a direct cause that matches `isCancellationReason`. It does not search arbitrary cause chains or suppress cleanup, restoration, quarantine or independent failures. Pre-execution cancellation retains the original signal reason and uses `isCancellationReason`. This read-only classifier does not stop a Host, release external resources or authorize replacement; applications still join their original lifecycle operations.

`apply`、`start`、`stop` 成功时 resolve 不可变 `ApplyResult`，只含 `stateRevision` 与 `affectedInstallations`；失败 reject。无变更时保留原修订并返回空的影响列表，不附加固定成功标记。

从上一版 API 更新时，将已删除的 Host inspect 方法替换为 `host.diagnostics.get()`。删除对旧 ApplyResult outcome 字段的判断；await 正常完成后处理成功，catch 中处理失败及结构化 details。不提供别名或兼容适配器。

Host 只在选项缺省时使用默认值；显式传入 null 的名字、安装列表或分组列表会被拒绝。声明、配置和 Service 提供值记录都接受空原型及其他 realm 的原生 Object 原型。配置捕获只读取共享输入对象一次并冻结结果；循环引用和过深嵌套仍然拒绝。与 Host 操作和 `context.lifetime` 一样，`context.logger`、`context.events`、`context.contributions` 的函数都可以单独传递；撤销它们的权限归 Instance。它们是 Core 自有的作用域，不会作为资源经 `ResourceAuthority` 认领。Host 创建时一次性捕获日志方法，保留原后端作为接收者；错误兜底同样使用捕获的方法。

宿主通过 `HostOptions.log(record)` 接收日志。`HostLogRecord` 保存级别、消息和业务参数。插件日志的 `instance` 来自原始 `InstanceMetadata`，Core 日志省略这个字段。插件继续调用 `context.logger` 的四个同步方法。宿主通过 `onError` 接收异步错误报告。Platform 拥有自己的终端日志接收方。

`isLogger` 只确认四个方法的形状，收窄到 `Logger<unknown>`，不能证明它们同步。`captureLogger` 保留已知输入逐个方法的返回类型；未知输入得到 `Logger<unknown>`。两者都不能把未知或异步后端转换成同步后端。上游已经擦除为 `void` 的返回信息仍由作用域日志的运行时检查保护。

## 高级组合原语

`dougong/advanced` 供适配器与领域扩展使用，不暴露 Engine 或可变安装注册表。

| 原语 | 职责 |
| --- | --- |
| `SnapshotPublisher`、`ReadonlyMapSnapshot` | 发布快照、提供只读集合。 |
| `batchSnapshotNotifications` | 在一个同步回调中批量发布，并可绑定通知的终端错误边界。返回 Promise 不能延长此次发布边界。 |
| `SerialQueue` | 顺序执行提交的操作。`run(operation, signal)` 返回 `Promise<ResolvedValue<Awaited<T>>>`，`settled()` 只等待此前已提交的操作完成；信号可立即撤回仍在排队的操作。操作开始后，由它自己决定结算。 |
| `capturePlainRecord` | 捕获普通记录的数据字段。插件配置请用 `captureConfiguration`。 |
| `recordFields<T>()(...keys)` | 从声明类型建立穷尽的允许字段集合，供 `capturePlainRecord` 使用。 |
| `resolveValue(value)` | 按共享异步结果协议解析一次，返回 `Promise<ResolvedValue<Awaited<T>>>`；冻结的 `{ value }` 回执保留已完成结果的身份。 |
| `assertSynchronous(value, message)` | 按同一协议拒绝异步返回值，并观察其完成或拒绝，避免留下未处理的拒绝。供同步协议适配边界使用；不会撤回已经开始的工作。 |
| `captureDataArray(input, label)` | 浅拷贝自有的稠密数据索引并冻结数组，不调用输入的方法或迭代器。元素的校验归调用方。 |
| `isTrimmedText(value)` | 接受非空且首尾无空白的字符串。身份按精确字符串比较，各层共用这一条规则，避免出现形似的身份。 |
| `captureLogger(logger)` | 接管日志后端时一次捕获四个方法及其原始接收者，保留已知方法的返回类型；未知输入只证明方法形状。 |
| `capturePluginDeclaration(input)` | 从未知输入捕获并验证不可变的 `AnyPlugin` 声明，复用 `definePlugin` 与 Core 安装边界的同一校验实现；不执行 setup 或 schema，不恢复已擦除的配置和 Service 类型。 |
| `onAbort(signal, callback)` | 观察真实取消，回调只接收一次原因；已取消时立即回调。返回的函数用于解除观察。手动派发名为 `abort` 的事件不能取消作用域。 |

`recordFields` 在编译期要求每个字段都被列出，包括可选字段和联合声明各分支的字段，并拒绝额外字段。元组每项必须是一个确定字段，不能用可能取多个字段名的联合值代替穷尽枚举。不接受无法证明完整性的宽化数组、数字或符号键，以及开放索引签名。它声明允许出现哪些字段；必填性和值的校验仍归对应输入边界。

较早的监听器调用 `stopImmediatePropagation()` 时，仍能收到真实取消。Core 和 Reactive 使用同一套原生状态读取与解绑逻辑。

Node 与浏览器使用同一份公开 API 组合：源信号的原生监听器负责订阅的存活期，`AbortSignal.any` 创建的私有依赖信号通过弱引用传递取消，避免被遗弃的订阅继续保留源信号和回调。两条入口共用一次原生状态判断与解绑；合成事件不会推进取消，解除观察只清理本次订阅，不修改源信号上的其他监听器。上游仍然存活时，临时合成信号上的订阅保持原生监听器的存活语义。

覆盖普通控制器信号的 `aborted`、`reason` 或监听方法不会改变真实取消结果。对于 `AbortSignal.timeout()` 或合成信号，Node 自身的原生监听器管理仍会读取 `aborted`：自定义 getter 抛错时，注册回滚并原样抛出该错误；若提前将它覆写为 `true`，请保留源信号或解绑函数直到观察结束，以免 Node 提前回收仍在等待的信号。

## 声明描述与可执行计划

`describePlugin(plugin, { jsonSchemaTarget })` 从 Plugin 的同一声明投影 `PluginDescriptor`，供文档、UI 与代理读取。描述不执行 setup 或 validate，不推测擦除后的 TypeScript 接口。`PluginConfigurationDescriptor.status` 区分 `schemaAbsent`（未声明运行时配置 schema）、`unavailable`（有验证器但无 JSON Schema 出口）、`available`（提供标准 JSON Schema 出口）；默认 target 为 `draft-2020-12`。`schemaAbsent` 不能说明是否需要配置，其结构与必填性未知；例如 `definePlugin<{ port: number }>(...)` 可以没有 schema，但安装仍必须提供配置。需要机器可发现的输入与输出描述时，由同一配置声明通过 Standard Schema 1.1 的 Standard JSON Schema 协议导出，不另加一份必填性标记。

`PluginDescriptor.requires` 保留依赖种类与可选性的关联：Service 的 `optional` 可以为 true 或 false，ExtensionPoint 的 `optional` 始终为 false。按 `kind` 分支读取时，公开类型保留这条保证。

`PlanReport.bindings.before/after` 展示绑定前后差异，`stopOrder` 与 `prepareOrder` 分别说明停止与准备顺序；所有候选准备成功后统一原子发布，因此没有单独的发布顺序。安装类 `PlanOperation` 携带 before/after `DeclarationSnapshot`，其中只含 pluginName 与公开 origin，不含配置载荷；分组操作只描述 id 与 parentId。`ImpactReason.previousProvider` 与 provider 保留提供者变化原因，包括可选依赖的提供者移除。

`BindingReport.optional` 同时判别提供者是否可以缺失：`optional: false` 的 `provider` 必为字符串；只有 `optional: true` 才允许 `provider: undefined`。必需 Service 的提供者缺失时，图构建直接拒绝，不会生成这种报告。`Host.explain()`、诊断快照和 Plan 使用同一个绑定类型。
