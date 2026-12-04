# Core API 参考

主包 `dougong` 是实际内核；默认导出面只有一个明确的运行模型。本页记录公开协议；边界、取舍与禁止事项的理由见[架构与设计理由](./architecture.md)，执行与故障处置见[计划与执行](../guide/transactions.md)。

## 公开导出

| 责任 | 导出 |
| --- | --- |
| 契约 / Contracts | `service`, `extensionPoint`, `event`, `optional`, `ContractKind`, `ContractValue`, `Service`, `ExtensionPoint`, `Event`, `OptionalService`, `Requirement` |
| 插件 / Plugins | `definePlugin`, `describePlugin`, `PluginDescriptor`, `PluginConfigurationDescriptor`, `PluginDescriptionOptions`, `Plugin`, `PluginAuthoring`, `AnyPlugin`, `PluginContext`, `Requirements`, `Provisions`, `ResolvedRequirement`, `ResolvedRequirements`, `ProvidedServices`, `InstanceMetadata` |
| 安装与计划 / Installation and planning | `ChangeSet`, `Group`, `Installation`, `InstallationDeclaration`, `InstallationOrigin`, `Plan`, `PlanReport`, `BindingReport`, `InstallationImpact`, `PlanOperation`, `DeclarationSnapshot`, `captureConfiguration`, `ConfigurationValue`, `ReadonlyConfiguration` |
| 运行 / Execution | `createHost`, `Host`, `HostOptions`, `ApplyResult`, `HostStatus`, `InstallationState` |
| 资源 / Resources | `LifetimeContext`, `ChildLifetime`, `Task`, `Cleanup`, `BackgroundTask`, `LifetimePhase`, `LifetimeSnapshot`, `UnresolvedObligation`, `Resource`, `Awaitable`, `disposeSymbol`, `asyncDisposeSymbol` |
| 事件与贡献 / Events and contributions | `Contribution`, `ContributionLease`, `ContributionView`, `ContributionOperations`, `EventListener`, `EventArguments`, `EventOperations` |
| 观察与错误 / Observation and errors | `HostSnapshot`, `InstallationSnapshot`, `GroupSnapshot`, `SnapshotView`, `VersionedSnapshotView`, `Logger`, `DougongError`, `ConfigurationValidationError`, `RecordedFailure`, `isError`, `isCancellationReason`, `isRestoredCancellation`, `ErrorSnapshot`, `ErrorDetails` |

多个渲染读者可以共用 `retainContributions(view, select, onChange)` 返回的 `RetainedContributions`。接入时绑定同一来源的 `get`、`subscribe`、`retain`。这三个方法足以构造共享读者。要切换来源，先释放旧句柄，再为新来源调用 `retainContributions`。借用前，读者按自有下标捕获 `get()` 返回的 ID 数组。每个不同的 ID 只调用一次 `retain`，跳过暂不可用的条目。每份租约只读取一次值，释放时使用取得租约时捕获的方法。选择函数按展示顺序返回要保留的 ID。源更新前多次读取会得到同一个数组。

`onChange` 作为源的快照订阅者，在已持有的租约归还后运行，必须同步完成；它的失败与其他订阅者一样由源报告。关闭句柄会归还选中的全部租约，并释放对源订阅、选择函数和通知回调的引用。同一次发布内递归读取会被拒绝。选择期间如源重新发布或句柄关闭，该次读取会抛错并归还尚未交付的租约。每项资源都会尝试归还一次。单个错误按原值抛出，多个错误按发生顺序放入 `AggregateError`，其中选择或退订的原始错误排在最前。

插件上下文的 `LifetimeContext` 只授予工作与资源登记能力；`child(label)` 返回可以提前释放的 `ChildLifetime`。关闭整个 Instance 始终经过 Engine。

`LifetimeContext.track(start)` 同步调用 `start(signal)`，返回原 Promise 及其操作方法。退出会取消该信号，并在普通资源清理前等待操作结算。操作失败由调用方接收。带回执或重试方法的原生 Promise 保留身份，退出依据其实际结算。仅实现 `then` 的操作先用 `Promise.resolve` 接入。

`LifetimeContext.acquire(factory)` 返回的 Promise 以实际被接管的资源完成。

契约身份取自令牌自身的数据字段。来自另一个 JavaScript Realm 的令牌，可凭相同的 `kind` 和 `id` 声明服务提供、声明依赖和借用服务。

## Plugin 声明

`Plugin<Configuration, Requires, Provides, ConfigurationInput>` 将实际 `requires`、`provides` 与 `setup` 配对。非空映射要求对应声明字段存在；回调不能反向推导出未声明依赖或提供项。声明映射只接受有限、确定且必填的字符串键，`provides` 内的单个 Service 令牌也不能独立取联合分支。需要动态选择时先构造完整 Plugin，再选择分支。可选 Service 用 `optional(token)` 声明，不把别名本身写成可选字段。

没有 `configuration` schema 时，`ConfigurationInput` 必须能直接赋给 `Configuration`；常规用法只给出同一个配置类型。输入输出不兼容时，`configuration` 必须是真实的 Standard Schema，安装接受其输入，`setup` 接受其输出的深只读视图。给传入 `definePlugin` 的声明显式标注类型时，使用 `PluginAuthoring<...>`。

`AnyPlugin` 表示类型已擦除的声明边界，不证明配置或 Service 的具体类型。加载器从未知数据进入 Core 时使用 `dougong/advanced` 的 `capturePluginDeclaration`，不会把未知模块断言成一个具体的 `Plugin<...>`。

`PluginAuthoring<Configuration, Requires, Provides, ConfigurationInput>` is the unbranded declaration accepted by `definePlugin`. Context adapters can derive their authoring fields with `Pick<PluginAuthoring<void, Requires, Provides>, "name" | "requires" | "provides">` and their setup result with `ReturnType<PluginAuthoring<void, Requires, Provides>["setup"]>`, then pass the composed Core declaration to `capturePluginDeclaration`. Keep `NoInfer` on callback dependency and provision types so setup cannot invent undeclared contracts. The adapter owns its added context; Core continues to own declaration capture, graph transitions and Lifetime shutdown. It must not cast a callback requiring extra context directly to `Plugin`.

## Host 与安装

`start(signal?)` 与 `apply(plan, signal?)` 可取消候选准备。执行前取消不消费 Plan；执行中取消须等待候选清理与恢复，结果区分 `restored` 与 `quarantined`，不会只提前结束外层 Promise。提交后的取消不改写结果。执行期间 `stop()` 与标准异步释放仍拒绝 busy，以防回调等待自己；应用持有并取消原请求信号。完整语义见[执行和结果](../guide/transactions.md#执行和结果)。

`createHost()` 创建空的 Host，初始状态为 `stopped`，修订为零。`HostOptions` 可指定名称、日志、错误报告和期限。可选的 `shutdownTimeoutMilliseconds` 约束每个 Lifetime 的退出等待，`restorationTimeoutMilliseconds` 约束失败后重建旧声明的准备阶段；两者不互相回退，不限制正常启动。每个 Installation ID 在 Host 中唯一，Group ID 也是应用声明的稳定身份。

`change.install(id, declaration, group?)` 创建具有固定 ID 和分组的 Installation。首次安装与替换都用 `InstallationDeclaration<P>` 提供插件、配置输入和可选来源。schema 要求输入时，声明必须带上 `configuration`。规划验证输入并保留输出，供 setup、重启和回滚使用。

`setup` 接收配置输出的深只读视图：记录字段、嵌套对象、数组与元组都不能修改。调用方仍可提供普通可变输入；Core 捕获输入和验证后的输出，Plugin 不获得这些数据的写权限。schema 的输入与原始输出类型保持各自含义，无 schema 的显式配置类型也遵守同一只读规则。类型保留普通 interface、联合与可选字段；有限数值、稠密数组和普通数据对象等要求仍由运行时捕获边界校验。

用 `ReadonlyConfiguration<T>` 表达配置捕获后的深只读类型。

在多个插件之间选择时，将插件及其配置放在同一份声明里。TypeScript 会逐个分支检查配置。

```ts
const declaration: InstallationDeclaration<typeof textPlugin | typeof numberPlugin> = useText
  ? { plugin: textPlugin, configuration: "text" }
  : { plugin: numberPlugin, configuration: 42 };
const installation = change.install("selected", declaration);
```

仅修改配置时，`change.configure(installation, input)` 保留 Plugin 和来源。若 Installation 的类型是 `Installation<First | Second>`，输入必须同时满足两个可能的 Plugin。若单个 Plugin 的输入类型是 `string | number`，两种输入均可使用。

安装时传入 `definePlugin` 的返回值。TypeScript 保留其配置输入的不变性，展开对象会丢失已捕获声明的类型身份。即使只改名称，也要把新对象交给 `definePlugin`。加载器通过 `capturePluginDeclaration` 验证未知输入，安装得到的 `AnyPlugin`。安装、替换和描述操作在运行时检查捕获的对象身份。接收另一份 Core 创建的 Plugin 时，先用本地工厂捕获。

`change.replace(installation, { plugin, configuration, origin })` 保留安装身份和分组，按新 Plugin 的声明处理输入。与首次安装一样，必填配置需要显式传入。可选配置省略时，schema 收到 `undefined`，可以生成默认值。省略 `origin` 会清除原来源。

泛型调用方可以直接转发 `InstallationDeclaration<P>`，返回的句柄仍是对应的 `Installation<P>`。也可以直接传递已绑定的 `change.install`。

```ts
function stage<P extends AnyPlugin>(
  change: ChangeSet,
  id: string,
  declaration: InstallationDeclaration<P>,
): Installation<P> {
  return change.install(id, declaration);
}
```

```ts
const change = host.change();
const group = change.group("workspace");
const installation = change.install("search", { plugin, configuration }, group);
await host.apply(await host.plan(change));
await host.start();

const next = host.change();
next.configure(installation, nextConfiguration);
const plan = await host.plan(next);
await host.apply(plan);

const remove = host.change();
remove.removeGroup(group);
await host.apply(await host.plan(remove));
await host.stop();
```

`installation(id)` 与 `group(id)` 只查询已提交声明。Installation 公开只读的 `id`、`groupId`、`status` 与 `origin`；Group 公开 `id` 与 `parentId`。所有变更由 ChangeSet 表达。`Plan.report.operations` 用 `configure` 和 `replace` 区分两种命令。

Host 快照中的每个分组包含 `id` 和 `parentId`。通过 `snapshot.installations.filter(item => item.groupId === group.id)` 读取其直接成员。

`host.use(token, callback)` 借用当前已提交 Service，对于回调的结果类型 `Result` 返回 `Promise<Awaited<Result>>`；失败时接收原拒绝原因。`host.contributions(token)` 提供贡献视图。`host.diagnostics.get()` 读取稳定的 Host 快照，`host.diagnostics.subscribe()` 观察其失效通知。按 `installation` 筛选 `snapshot.bindings` 可查询指定安装的服务绑定。标准 `[Symbol.asyncDispose]` 加入 stop。

## 执行与诊断

Host 状态为 `stopped`、`starting`、`running`、`changing`、`stopping`、`quarantined`。隔离是整个 Host 的终止状态，不提供原地恢复；操作边界与替换前提见[隔离后的应用处理](../guide/transactions.md#quarantine)。`Plan.report` 可序列化，不包含模块、函数、真实配置载荷或可变运行对象。`HostSnapshot` 中 Lifetime 也是普通数据快照。

订阅统一 `get/subscribe`，不重放，使用标准 Disposable 取消。`ContributionView.use(id, callback)` 借用贡献所有者，同样返回 `Promise<Awaited<Result>>`；`get()` 仅给出冻结的有序 ID 数组；调用处理函数通过 `use`。需要跨同步渲染持有值的读取方调用 `retain(id)`，得到带 `value` 与 `[Symbol.dispose]` 的冻结 `ContributionLease`；条目尚未发布、已撤回或提供方已封闭时返回 `undefined`。租约与未完成的 `use` 一样让所有者保持忙碌：影响该所有者的 Host 变更以 `HOST_BUSY` 拒绝，显式释放子 Lifetime 会立即撤回子树，再等待未归还的租约。读者观察到贡献退出快照时应归还租约。租约是控制句柄，不能用 `lifetime.use` 认领。`EventOperations.on/emit` 支持同步或异步监听，emit 等待所有监听结果并汇总失败；每次监听调用借用其所有者。`ContributionOperations.add` 登记带 owner 的贡献。

Host 转换期间，未受影响的所有者更新贡献时，新值随下一次贡献快照一起发布。发布前 `use` 和 `retain` 从该所有者借用上一次发布的值。

`SnapshotView.subscribe` 与 `batchSnapshotNotifications` 的回调必须同步完成。公开类型拒绝直接返回 Promise、PromiseLike、可能带有可调用 `then` 的对象，以及包含这些异步分支的联合结果；普通同步返回值与包含 Promise 的数据对象仍然允许。动态输入或已经被上游声明为 `() => void` 的回调仍由运行时校验，已经开始的异步续体无法撤回。需要后台工作时，在同步通知中显式调用 `Lifetime.spawn`。

`SnapshotPublisher` 的错误报告函数也必须同步完成，并且只执行报告副作用，不返回业务结果。若简写回调意外返回 `Array.push` 的计数，改用不返回值的代码块，例如 `error => { errors.push(error); }`。同步抛出的报告错误会与原订阅错误一起保留；动态输入仍经过运行时同步校验。

订阅者失败交给其发布者的错误报告函数。报告函数是最后一层边界：它自身失败时，订阅者与报告函数的错误合并为 `AggregateError`，在独立微任务中作为未捕获错误报告，不会经由恰好投递通知的操作抛出，也不覆盖已经确定的业务结果。

`ErrorDetails` 给出 outcome、phase、stateRevision 和可选的安装、契约、依赖路径与影响范围。`RecordedFailure` 是脱离资源图的诊断投影；原始拒绝的 cause 仍由直接调用者接收。

`isCancellationReason` 按原生信号的取消原因身份分类，不把任意同名错误视为取消；带有同一原因的 `AbortError.cause` 数据属性也可建立因果。完整契约见[生命周期与资源](../guide/lifetime.md)。

`isRestoredCancellation(signal, error)` recognizes only a `TRANSITION_FAILED` receipt with the original transaction's `restored` outcome and a direct cause that matches `isCancellationReason`. It does not search arbitrary cause chains or suppress cleanup, restoration, quarantine or independent failures. Pre-execution cancellation retains the original signal reason and uses `isCancellationReason`. This read-only classifier does not stop a Host, release external resources or authorize replacement; applications still join their original lifecycle operations.

`apply`、`start`、`stop` 成功时 resolve 不可变 `ApplyResult`，只含 `stateRevision` 与 `affectedInstallations`；失败 reject。无变更时保留原修订并返回空的影响列表，不附加固定成功标记。

从上一版 API 更新时，将已删除的 Host inspect 方法替换为 `host.diagnostics.get()`。删除对旧 ApplyResult outcome 字段的判断；await 正常完成后处理成功，catch 中处理失败及结构化 details。不提供别名或兼容适配器。

Host 只在选项缺省时使用默认值；显式传入 null 的名字、安装列表或分组列表会被拒绝。声明、配置和 Service 提供值记录都接受空原型及其他 realm 的原生 Object 原型。配置捕获冻结结果，循环引用会被拒绝。与 Host 操作和 `context.lifetime` 一样，`context.logger`、`context.events`、`context.contributions` 的函数都可以单独传递；撤销它们的权限归 Instance。它们是 Core 自有的作用域，不能作为资源接管。

宿主通过 `HostOptions.log(record)` 接收日志。`HostLogRecord` 保存级别、消息和业务参数。插件日志的 `instance` 来自原始 `InstanceMetadata`，Core 日志省略这个字段。插件继续调用 `context.logger` 的四个同步方法。应用可通过 `onError` 接收异步错误报告。自定义报告回调失败时，原错误和报告失败一起交给 `log`。同一次报告只调用一次终端日志接收方。Platform 及其他集成可直接将 `host.reportError` 作为错误回调传递。

## 高级组合原语

`dougong/advanced` 供适配器与领域扩展使用，不暴露 Engine 或可变安装注册表。

| 原语 | 职责 |
| --- | --- |
| `SnapshotPublisher` | 读取函数接收上次成功的快照，首次为 `undefined`。其 `VersionedSnapshotView` 提供 `version()`，每次失效时即更新，早于批量通知。读取版本无需构造快照。 |
| `batchSnapshotNotifications` | 在一个同步回调中批量发布，回调结束后统一投递通知。返回 Promise 不能延长此次发布边界。 |
| `SerialQueue` | 顺序执行提交的操作。`run(operation, signal)` 返回 `Promise<Awaited<T>>`，`settled()` 只等待此前已提交的操作完成；信号可立即撤回仍在排队的操作。操作开始后，由它自己决定结算。 |
| `capturePlainRecord` | 捕获普通记录的数据字段。插件配置请用 `captureConfiguration`。 |
| `recordFields<T>()(...keys)` | 从声明类型建立穷尽的允许字段集合，供 `capturePlainRecord` 使用。 |
| `captureSynchronousDisposer(resource, missing)` | 在取得资源时保存其同步释放方法和接收者，返回无参数释放函数。缺少该方法时抛出带有 `missing` 的 TypeError，释放方法须同步返回。 |
| `assertSynchronous(value, message)` | 按同一协议拒绝异步返回值，并观察其完成或拒绝，避免留下未处理的拒绝。供同步协议适配边界使用；不会撤回已经开始的工作。 |
| `walkDependencies(roots, dependencies, events)` | 按输入顺序深度优先遍历依赖。首次进入时调用 `enter(node, parent)`，依赖遍历结束时调用 `leave(node)`。回边触发 `cycle(path)`，路径首尾为同一个节点。 回调须同步完成。遇到失败时，从最深依赖到根依次关闭仍打开的迭代器。 |
| `captureDataArray(input, label)` | 按下标浅拷贝数组并冻结副本。每个下标都须有自有元素，遇到空位时抛出带下标的 TypeError。元素值由调用方校验。 |
| `isTrimmedText(value)` | 接受非空且首尾无空白的字符串。身份按精确字符串比较，各层共用这一条规则，避免出现形似的身份。 |
| `capturePluginDeclaration(input)` | 从未知输入捕获并验证不可变的 `AnyPlugin` 声明，与 `definePlugin` 共用捕获实现；不执行 setup 或 schema，不恢复已擦除的配置和 Service 类型。 |
| `onAbort(signal, callback)` | 在信号取消时以原始原因调用一次回调，已取消时立即调用。其他监听器截断事件传播时仍会收到取消。返回的函数解除观察。 |
| `waitForResult(signal, start)` | 在父信号有效时同步调用 `start(operationSignal)`。每次调用取得独立信号。等待期间取消时，操作信号收到 `AbortError`，调用方的 Promise 以父信号的原始原因拒绝。原操作仍负责清理资源，迟到的拒绝会被观察。 操作完成时先解除父信号订阅，再交付结果或错误。 |

`recordFields` 在编译期要求每个字段都被列出，包括可选字段和联合声明各分支的字段，并拒绝额外字段。元组每项必须是一个确定字段，不能用可能取多个字段名的联合值代替穷尽枚举。不接受无法证明完整性的宽化数组、数字或符号键，以及开放索引签名。它声明允许出现哪些字段；必填性和值的校验仍归对应输入边界。

## 声明描述与可执行计划

`describePlugin(plugin, { jsonSchemaTarget })` 从 Plugin 的同一声明投影 `PluginDescriptor`，供文档、UI 与代理读取。描述不执行 setup 或 validate，不推测擦除后的 TypeScript 接口。`PluginConfigurationDescriptor.status` 区分 `schemaAbsent`（未声明运行时配置 schema）、`unavailable`（有验证器但无 JSON Schema 出口）、`available`（提供标准 JSON Schema 出口）；默认 target 为 `draft-2020-12`。`schemaAbsent` 不能说明是否需要配置，其结构与必填性未知；例如 `definePlugin<{ port: number }>(...)` 可以没有 schema，但安装仍必须提供配置。需要机器可发现的输入与输出描述时，由同一配置声明通过 Standard Schema 1.1 的 Standard JSON Schema 协议导出，不另加一份必填性标记。 验证和导出方法在声明时各捕获一次，调用时保留原协议对象作为接收者。

`PluginDescriptor.requires` 保留依赖种类与可选性的关联：Service 的 `optional` 可以为 true 或 false，ExtensionPoint 的 `optional` 始终为 false。按 `kind` 分支读取时，公开类型保留这条保证。

依赖 Plan 基线版本的工作可观察 `plan.revisionSignal`。第一个后续提交以 `PLAN_STALE` 使信号失效，隔离以 `HOST_QUARANTINED` 使其失效。消费空 Plan 时基线仍有效。调用 `host.apply` 时传入调用方自己的取消信号。

`PlanReport.bindings.before/after` 展示绑定前后差异，`stopOrder` 给出停止顺序。`candidates.action` 表示 Host 将提交声明（`declare`）或准备运行实例（`prepare`），`candidates.installations` 按相应顺序列出安装 ID 和来源。所有候选准备成功后统一原子发布，因此没有单独的发布顺序。安装类 `PlanOperation` 携带 before/after `DeclarationSnapshot`，其中的 `plugin` 是冻结的 `PluginContractDescriptor`，`origin` 给出公开来源。Host 安装快照使用同一份 `plugin`，可以读取 `plugin.name`、按别名声明的 `plugin.requires` 和 `plugin.provides`。读取这些字段不调用配置 schema 的导出器；分组操作只描述 id 与 parentId。每个受影响安装在 `PlanReport.impact` 中占一项。直接变更记录 `installed`、`updated` 或 `removed`。间接重启记录 `providerChanged`，其 `services` 数组按声明顺序列出每份受影响的服务契约及变更前后的提供方。

`BindingReport.optional` 同时判别提供者是否可以缺失：`optional: false` 的 `provider` 必为字符串；只有 `optional: true` 才允许 `provider: undefined`。必需 Service 的提供者缺失时，图构建直接拒绝，不会生成这种报告。Host 诊断快照和 Plan 使用同一个绑定类型。

空 Plan 和只改变 Group 的 Plan 复用已提交安装图及其冻结的绑定清单。只改变 Group 的提交推进 Host 修订，沿用现有 Instance。提交前取消保留原修订，并返回调用方提供的原因。移除 Group 同时移除其拥有的 Installation 时，按实际安装变更重新编译依赖。
