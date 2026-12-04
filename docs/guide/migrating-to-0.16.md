# 从 0.15 迁移到 0.16.0

升级到 0.16.0 时，一起更新应用使用的 `dougong`、`@dougongjs/platform` 和 `@dougongjs/reactive`。用类型检查定位签名变更，再用应用集成测试验证租约、取消和启停时序。

在 Host 安装快照和计划操作的 `before/after` 中，用 `entry.plugin.name` 读取插件名。原安装快照上的契约 ID 数组改为 `entry.plugin.requires.map(({ id }) => id)` 和 `entry.plugin.provides.map(({ id }) => id)`。每个依赖项还提供别名、种类和可选性。插件运行上下文中的 `metadata.pluginName` 继续表示当前实例的插件名。

`definePlugin` 在声明时捕获 Standard Schema 的 `vendor`、`validate` 和 JSON Schema 导出方法。需要更换这些方法时，用新的 `configuration` 调用 `definePlugin`，再用 `change.replace(installation, { plugin, configuration: input })` 发布。需要调用供应商专有方法时保留原 schema 对象；`plugin.configuration` 提供冻结的标准协议。

## 处理暂不可借用的贡献

将直接读取租约的代码改为先判断返回值。条目暂不可借用时，`retainContributions` 自动略过它。自定义来源也应从 `retain(id)` 返回 `undefined` 来表达缺项，其他错误会传给读取方。

```ts
using lease = view.retain(id);
if (lease) render(lease.value);
```

自定义来源的 `get()` 应把发布的 ID 逐个写入数组自身的下标。共享读者会在取得第一份租约前捕获全部 ID。展示顺序由 `select` 返回的可迭代对象决定。

## 首次安装与替换共用一份声明

首次安装把 ID 放在第一个参数，可选 Group 放在第三个参数。插件、配置和来源放在同一份声明里，安装和替换都接受它。原来保存的 `InstallationArguments<P>` 元组、`InstallationOptions<P>` 和 `InstallationReplacement<P>` 改用 `InstallationDeclaration<P>`。泛型调用方可以直接转发声明对象。

```ts
const initial = host.change();
const group = initial.group("workspace");
const declaration = { plugin: searchPlugin, configuration, origin };
const installation = initial.install("search", declaration, group);
await host.apply(await host.plan(initial));

const change = host.change();
change.replace(installation, { ...declaration, configuration: nextConfiguration });
await host.apply(await host.plan(change));
```

## 传递签发的原始句柄

把原始 `ChangeSet`、`Plan`、`Installation`、`Group`、`Artifact` 和 `Registration` 传给对应命令。TypeScript 现在会拒绝用对象展开构造的副本。需要序列化计划时保存 `plan.report`，要执行计划时保留原始 `plan`。可以继续单独传递已绑定的 `change.install` 等函数。

## 分别修改配置与替换插件

原来只给 `change.update` 传配置的调用改成 `change.configure(installation, input)`，原插件和来源会继续生效。替换插件改用 `change.replace(installation, { plugin, configuration, origin })`，声明类型为 `InstallationDeclaration`。需要沿用旧输入或旧来源时显式传入。省略可选输入会让新插件收到 `undefined` 或取得 schema 的默认值。计划报告中的 `update` 操作改为 `configure` 或 `replace`，影响原因仍为 `updated`。

## 读取 Artifact 的来源

通过 `artifact.origin` 读取清单和修订。Authorizer 读取 `request.origin`，激活预览读取 `selection.origin`，Registration 快照读取 `selectedOrigin`。把 `ArtifactDescriptor` 类型导入改为 `ArtifactOrigin`。成功安装后，`registration.snapshot?.activeOrigin === artifact.origin`。已有 Core 来源数据可直接读取。

## 直接传入监听与贡献的所有者

把 `events.on` 和 `contributions.add` 的最后一个参数从 `{ lifetime: child }` 改为 `child`，把导入的 `LifetimeOwnership` 类型换为 `LifetimeContext`。省略该参数时，监听或贡献归当前 Instance 的 Lifetime。

## 同步撤销订阅和贡献租约

自定义 Readable、Host 诊断视图和贡献视图返回的订阅，以及贡献租约，其 `[Symbol.dispose]()` 必须同步完成。返回 Promise 或其他 thenable 会让释放方收到 `TypeError`。需要等待的资源应由 Lifetime 通过 `Symbol.asyncDispose` 接管。

## 传入加载与授权函数

将 `loader`、`authorizer` 选项改为函数 `load` 和 `authorize`。需要接收者的方法由应用绑定，例如 `load: adapter.load.bind(adapter)`。内存模块表使用 `load: memoryLoader([[reference, plugin]])`，原生模块使用 `load: importPlugin`，固定权限列表使用 `authorize: allowPermissions(grants)`。自定义加载函数直接返回插件声明或解析为声明的 Promise。ES 模块继续默认导出插件。

## 读取 Manifest 数据记录

插件配置中的数组、Manifest 的 `activation` 和 `permissions`，以及 Platform 命令的句柄数组都要求每个下标有自有元素。请显式填入需要声明的值。Manifest 的标识列表还要求元素互异，重复值的错误包含字段名和下标。

已验证的 Manifest、其依赖字典和已提交的 Artifact origin 都是原型为 null 的冻结数据记录。用 `Object.hasOwn(manifest.dependencies, name)` 检查依赖名称。JSON 的键、值和数组顺序保持一致。

## 由错误声明诊断字段

从捕获的 `PermissionDeniedError` 读取 `denial.fields.manifestName` 与 `denial.fields.denied`。`RecordedFailure.capture(error)` 和 `new RecordedFailure(error)` 均删除字段名参数。需要记录自定义字段时，由创建该异常的代码声明。 使用应用当前 Core 导出的 `RecordedFailure.fields` 声明公开字段。通过全局符号表查到的旧键会被忽略。

```ts
const error = Object.assign(new Error("Delivery failed"), {
  [RecordedFailure.fields]: { revision: "r1" },
});
const snapshot = RecordedFailure.capture(error);
```

## 安装已捕获的插件声明

原始对象用 `PluginAuthoring<...>` 标注，交给 `definePlugin` 后再安装或替换。展开已有 Plugin 后也要重新调用 `definePlugin`。未知模块或另一份 Core 创建的声明，用本地 `capturePluginDeclaration` 接收。JavaScript 调用安装、替换或描述操作时也须传入已捕获对象。

## 直接等待异步结果

`host.use`、`ContributionView.use`、`Task.result`、`LifetimeContext.run` 和 `SerialQueue.run` 的 Promise 直接以结果完成，不再交付 `{ value }` 回执；`LifetimeContext.acquire` 直接以被接管的资源完成，不再交付 `{ resource }` 回执。`ResolvedValue` 类型和 `dougong/advanced` 的 `resolveValue` 已移除，需要等待任意结果时使用 `await` 或 `Promise.resolve`。

```ts
const answer = await host.use(SEARCH, (search) => search.query(query));
const connection = await lifetime.acquire(async (signal) => openConnection(signal));
```

失败仍以原原因拒绝 Promise。异步结果一律按标准 Promise 语义解析。

`lifetime.track` 直接接受原生 Promise（含带有回执方法的 Promise），并按其实际结算释放资源。手写 thenable 可用 `lifetime.track(signal => Promise.resolve(start(signal)))`。若还需 SDK 专有方法，保留 SDK 返回的对象。

借用回调的返回值通过 `await host.use(service, callback)` 获取。借用者若依赖原生 SDK 回执上的附加方法，应在回调内使用该回执。

## 移除资源域选项

`createResourceAuthority`、`ResourceAuthority` 与必填的 `HostOptions.resourceAuthority` 已移除，`createHost()` 可以不带选项调用。删除创建 authority 的代码，并从 `createHost` 的选项中去掉 `resourceAuthority`：

```ts
const host = createHost({ name: "application" });
```

Core 自己记录资源所有权：同一个外部资源对象同一时刻只有一个 Lifetime 所有者，Core 返回的控制句柄不能被 `use` 或 `acquire` 接管。这些规则在一份 Core 内成立；不要在两份独立打包的 Core 之间传递同一个资源的所有权。

## 更新自托管的 import map

`dougong` 与 `@dougongjs/reactive` 不再发布 `runtime/` 目录，也不再声明私有的 `#abort-listener` 导入。直接托管原生模块时，从 import map 中删除这两个包的 `scopes` 条目，只映射包入口；使用打包工具的应用无需修改。

## 同步完成保留贡献的变化回调

`retainContributions(source, select, onChange)` 的 `onChange` 是源快照的订阅者：它必须同步完成，返回 Promise 的回调会被类型检查和运行时拒绝，失败交给源的报告器。需要异步工作时，在回调里交给 `lifetime.spawn`。

## 只提交普通数据

`Manifest.dependencies` 只接收以 Registration 名称为键的普通对象。把数组或 Map 转成明确的名称到 semver 范围的记录，再交给 `defineManifest()` 或 `catalog.add()`。

声明、选项与配置仍须是普通数据记录，但 Core 不再为可疑输入付出额外代价：访问器属性按普通读取取值，符号键与不可枚举属性被忽略，配置不再限制嵌套深度。在根快照读取 `snapshot.truncated` 判断诊断是否超出额度。重复引用（包括环）保留原名称、消息、可选错误码及 `repeated: true`。需要完整数据时读取命令交付的原始异常。

隔离后的各次失败按报告顺序追加到 `host.diagnostics.get().error?.errors`。迟到的失败到达后，首个条目仍是原来的对象。

## 调整报告形态

自定义 Host 诊断适配器需要在 `get` 和 `subscribe` 之外转发 `version: host.diagnostics.version`。这个版本反映诊断失效，包括图提交之间的执行活动。识别已提交的图仍使用 `host.stateRevision`。

若自定义适配器曾通过替换命令方法切换 Host，应先释放原 Platform，再用新 Host 调用 `createPlatform({ id, apiVersion, host, load })`。已创建的 Platform 始终使用接入时绑定的命令执行和释放其安装。

通过 `const snapshot = host.diagnostics.get()` 读取同一版快照。将 `host.explain(id)` 改为 `snapshot.bindings.filter(row => row.installation === id)`；原来分组快照里的 `installations` 数组改为 `snapshot.installations.filter(row => row.groupId === group.id).map(row => row.id)`。

需要在隔离后显示贡献时，提前保存 `host.contributions(point)` 返回的视图，再用 `view.get()` 读取最终 ID。Host 进入隔离后，新调用会同步抛出 `HOST_QUARANTINED`。

读取 `ConfigurationValidationError.issues` 时，直接使用 `issue.path` 中的字符串和数值。原先的 `segment.key` 改为 `segment`。符号和非有限数值按文本输出，验证器仍可返回 Standard Schema 的 `{ key }` 段。

`batchSnapshotNotifications` 只接受一个操作回调，不再接收通知错误边界。订阅者失败交给其发布者的错误报告函数；报告函数自身失败时，错误作为未捕获错误在独立微任务中报告，不再经由批处理调用方抛出。`PlanReport.execution` 与 `ActivationPreview.deferred` 这两个恒定字段已移除：框架发布始终原子可见、不回滚外部副作用，预览也始终不执行准入、模块与配置验证、Core 绑定和 setup。`PlatformErrorCode` 仍是同一组错误码。

公开 Plan 只描述显式安装变更。`PlanReport.intent`、`affectedInstallations`、`reasons` 和 `ImpactReason` 已移除。通过 `plan.report.impact` 遍历每个受影响的安装。条目的 `kind` 为 `providerChanged` 时，读取 `services` 查看所有引起重启的契约。`host.apply()`、`start()` 和 `stop()` 返回的 `ApplyResult.affectedInstallations` 继续列出安装 ID。

原来读取 `prepareOrder` 或 `report.preparations` 的代码，先检查 `plan.report.candidates.action === "prepare"`，再用 `plan.report.candidates.installations.map(({ id }) => id)` 读取准备顺序。`declare` 给出停止态将提交的声明。每一项同时给出 Core 规划时捕获的候选来源。Host 运行时，Platform 按准备顺序准入自己管理的安装。Host 停止时按声明操作顺序准入。

## 更新错误码处理

`LIFETIME_BUSY` 已移除。影响忙碌工作的 Host 变更一直以 `HOST_BUSY` 拒绝；按 `LIFETIME_BUSY` 分支的代码改为处理 `HOST_BUSY`。

Platform 最终准入被打断时，按 `PLAN_STALE` 和 `HOST_QUARANTINED` 处理。`ACTIVATION_STALE` 用于加载期间原计划复用的 Installation 已改变的情况。

## 不要重新赋值冻结句柄的成员

Host、ChangeSet、快照与贡献视图、事件与贡献操作、Platform、Catalog 和 Signal 的成员声明为只读函数属性。运行时这些对象一直是冻结的；重新赋值成员现在在类型检查时报错。需要替换行为时包装整个对象。

## 直接按事件名激活

把 `platform.trigger(event, options)` 改为 `platform.activate(event, options)`。将同一个事件名传给 `platform.preview(event)`，即可检查当前匹配的根及其依赖。

## 通过激活选项移除 Registration

`platform.remove(...registrations)` 已移除，它与带 `remove` 选项的激活是同一个命令。只移除时传入空的激活目标；需要取消时同样传入 `signal`：

```ts
await platform.activate([], { remove: [obsolete] });
```

## 在 Host 上配置 Platform 的错误报告

将 Platform 构造参数中的 `onError` 或旧 `logger` 移到 `createHost`。同一 Host 只配置一次。省略 `onError` 时，观察者的错误交给 Host 日志。自定义回调抛错或拒绝时，日志收到包含原错误和回调错误的 `AggregateError`。自定义 Host 测试替身也须提供可独立调用的 `reportError(error)`。原有的 `isLogger` 和 `captureLogger` 已移除。`Logger` 描述插件的 `context.logger`。

```ts
const host = createHost({ onError: (error) => log.error(error) });
const platform = createPlatform({ id, host, apiVersion, load });
```

## 通过 Plan 提交首次安装

将原先的 `HostOptions.groups` 和 `HostOptions.installations` 移入 ChangeSet。先创建父 Group，再把句柄传给子 Group 和 Installation。需要保存安装命令时，用 `InstallationDeclaration<P>` 保存插件、配置和来源。

```ts
const host = createHost();
const change = host.change();
const parent = change.group("workspace");
change.install("search", { plugin, configuration }, parent);
await host.apply(await host.plan(change));
await host.start();
```

首次非空提交将修订从零推进到一。应用在 `plan()` 处理 schema 或依赖图错误，启动和重启复用已验证的配置。父句柄直接表达无环的所有权树，原构造错误码 `GROUP_CYCLE` 和 `GROUP_MISSING` 随之移除。

## 更换响应式连接

`bridge` 和 `observe` 在接入时绑定 `get`、`subscribe` 和实际使用的所有者方法。曾通过覆盖这些方法切换来源或父 Lifetime 的调用方，需要显式重连。切换观察时先 `await observation[asyncDisposeSymbol]()`，再调用 `observe(nextOwner, nextSource, observer)`。桥接由所有者关闭，可为需要独立切换的桥接分配子 Lifetime。贡献读者同样绑定初次传入的来源。调用 `reader[disposeSymbol]()` 后，可用新来源创建读者。

## 使用标准释放类型

移除从 `dougong` 和 `@dougongjs/reactive` 导入的 `Disposable`、`AsyncDisposable`。这两个全局类型由 TypeScript 的 `ESNext.Disposable` 提供。运行时继续从包中导入 `disposeSymbol` 和 `asyncDisposeSymbol`，以覆盖各个受支持的浏览器。

```ts
const subscription: Disposable = host.diagnostics.subscribe(render);
subscription[disposeSymbol]();
```

## 读取 Platform 集合

用 `snapshot.registrations[name]` 读取注册快照，`Object.keys(snapshot.registrations)` 列出名称。键的枚举遵循 JavaScript 对象顺序。需要按选择顺序取得命令句柄时，使用 `platform.registrations()`。用 `platform.catalog.list()` 枚举可用 Artifact 的冻结数组，用 `platform.catalog.get(name, revision)` 查找指定修订。`dougong/advanced` 的 `ReadonlyMapSnapshot` 已移除。

通过 `registration.snapshot` 读取 `status`、`activeOrigin`、`selectionRevision` 和 `error`。移除后快照为 `undefined`。要保留最后一次修订或错误，在移除前保存快照。将 `RegistrationStatus` 改为 `RegistrationSnapshot["status"]`。激活失败的原因可读 `registration.snapshot?.error?.cause`。应用可以用 `RecordedFailure.capture(error)` 提取自身的错误数据。

在关闭 Platform 之前提交 Catalog 新增与撤回。进入关闭流程后，两项写入都会同步抛出 `PLATFORM_UNAVAILABLE`。
