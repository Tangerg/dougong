# 从 0.15.0 迁移到 0.16.0

将应用使用的 `dougong`、`@dougongjs/platform` 和 `@dougongjs/reactive` 一起升级到 0.16.0。完成下列改动后，运行应用的类型检查和集成测试。[0.16.0 发布说明](../reference/release-0.16.0.md)

## 创建 Host，提交安装

删除 `createResourceAuthority`、`ResourceAuthority` 和 `HostOptions.resourceAuthority`。一份 Core 负责它创建的所有 Lifetime，同一外部资源对象同时只能由其中一个 Lifetime 接管。跨包共享资源的应用需要共用同一份 Core。

将 `HostOptions.groups` 和 `installations` 移入第一次变更。父 Group 先于子 Group 创建，安装时传入 Group 句柄。配置和依赖在规划时验证，运行插件从 `start()` 开始。

```ts
const host = createHost();
const change = host.change();
const group = change.group("workspace");
const search = change.install("search", { plugin, configuration, origin }, group);
await host.apply(await host.plan(change));
await host.start();
```

- 首次安装和替换都使用 `InstallationDeclaration<P>`。原来保存的 `InstallationArguments`、`InstallationOptions`、`InitialInstallation` 或 `InstallationUpdate`，按用途改为声明对象或配置输入。
- 原先只更新配置的 `change.update` 改为 `change.configure(search, input)`。替换插件用 `change.replace(search, { plugin, configuration, origin })`。需要沿用的来源和输入要显式传入，省略可选输入时新插件收到 `undefined` 或 schema 默认值。
- 用 `definePlugin` 捕获 `PluginAuthoring` 声明及其 Standard Schema 方法。更换 schema 时重新声明并替换插件。对未知模块或另一份 Core 的声明，适配器可调用 `dougong/advanced` 的 `capturePluginDeclaration`。
- 将签发的原始 ChangeSet、Plan、Installation、Group、Artifact 和 Registration 交回命令。序列化检查结果用 `plan.report`。TypeScript 会拒绝展开复制的句柄，也会拒绝给冻结的操作接口重新赋值。[计划与执行](./transactions.md)

## 等待结果，释放资源

`host.use`、`ContributionView.use`、`Task.result`、`lifetime.run` 和 `SerialQueue.run` 直接给出异步结果。去掉对 `{ value }` 的解构。`lifetime.acquire` 直接返回已接管的资源，去掉 `{ resource }`。删除 `ResolvedValue` 和 `resolveValue` 导入。

```ts
const answer = await host.use(SEARCH, (search) => search.query(query));
const connection = await lifetime.acquire((signal) => openConnection(signal));
```

需要 SDK 回执上的附加方法时，在借用回调内调用。`lifetime.track(start)` 返回 `start` 创建的原生 Promise。手写 thenable 可在 `start` 内用 `Promise.resolve` 转换。释放类型使用 TypeScript 全局 `Disposable` 和 `AsyncDisposable`（`ESNext.Disposable`），运行时继续使用包导出的 `disposeSymbol` 和 `asyncDisposeSymbol`。

## 管理贡献和观察

- `events.on` 和 `contributions.add` 的最后一个参数直接传子 Lifetime，原先的 `{ lifetime: child }` 及 `LifetimeOwnership` 分别换成 `child` 和 `LifetimeContext`。关闭子 Lifetime 会先撤回贡献，再等已接纳的借用归还。删除原来的 `LIFETIME_BUSY` 分支。会销毁忙碌代次的 Host 变更以 [`HOST_BUSY`](../reference/errors.md) 拒绝。
- `view.retain(id)` 可以返回 `undefined`。`retainContributions` 会略过暂时借不到的条目。自定义来源的 `get()` 要返回每个下标都有自有元素的 ID 数组。订阅、租约的释放方法及读者的 `onChange` 必须同步完成，异步工作可交给 `lifetime.spawn`。
- `bridge`、`observe` 和贡献读者在接入时捕获来源操作。切换来源时释放旧连接并重新创建。需要隔离后继续显示贡献时，在 Host 健康时取得视图。隔离后新请求会同步抛出 [`HOST_QUARANTINED`](../reference/errors.md)，已有视图仍可读取最终 ID。[应用代码](./application-code.md)

## 加载与激活外部插件

用函数 `load` 和 `authorize` 替换 `loader` 和 `authorizer`。原来的 `ImportLoader`、`MemoryLoader`、`PermissionSet` 分别换为 `importPlugin`、`memoryLoader`、`allowPermissions`。ES 模块继续默认导出插件，使用 `load: importPlugin` 加载。内存模块表直接存插件声明；自定义加载器也直接返回声明或其 Promise。依赖 `this` 的方法先绑定接收者。将 `PlatformOptions.logger` 移到 Host 的 `log` 或 `onError`，自定义 Host 适配器须提供 `reportError`。移除 `isLogger`、`captureLogger` 的导入。

```ts
const platform = createPlatform({
  id, apiVersion, host,
  load: memoryLoader([[reference, plugin]]),
  authorize: allowPermissions(grants),
});
await platform.activate(event);
await platform.activate([], { remove: [obsolete] });
```

原来的 `trigger(event)` 改用 `activate(event)`，`preview(event)` 可在执行前检查交付图。上例最后一行替代 `remove(...registrations)`。预览移除了恒定字段 `deferred`。最终准入遇到 Host 基线变化或隔离时，分别处理 [`PLAN_STALE`](../reference/errors.md) 或 [`HOST_QUARANTINED`](../reference/errors.md)。加载期间复用的安装已改变时，处理 [`ACTIVATION_STALE`](../reference/errors.md)。

- 将 `ArtifactDescriptor` 换为 `ArtifactOrigin`。发行物、授权请求和预览选择均从 `origin` 读取修订与 Manifest。`registration.snapshot?.selectedOrigin` 是选择，`activeOrigin` 是 Core 实际提交的来源。
- 用 `catalog.list()` 枚举冻结的 Artifact 数组，`catalog.get(name, revision)` 查询指定修订。适配器可删除 `dougong/advanced` 的 `ReadonlyMapSnapshot` 导入。Platform 开始关闭后，Catalog 写入会抛出 [`PLATFORM_UNAVAILABLE`](../reference/errors.md)。
- 用 `platform.registrations()` 按选择顺序获取句柄。诊断中的 `snapshot.registrations[name]` 是按名查询的记录。状态和错误位于 `registration.snapshot`，移除后该值为 `undefined`。需要保存最后状态时先保存快照，`RegistrationStatus` 改用 `RegistrationSnapshot["status"]`。
- `Manifest.dependencies` 使用名称到 semver 范围的普通记录。用 `Object.hasOwn` 查询冻结的空原型记录。配置、Manifest 和命令的数组每个下标都要有自有值，权限与激活事件列表中的名称要互异。[Platform 规范](../reference/platform.md)
- 一次激活会并发调用它的 Loader，随后并发发起 `activate` 准入，不再按选择顺序逐个执行。逐个弹窗询问用户的 Authorizer 应自行串行化调用。

## 更新计划报告与诊断工具

| 0.15.0 的读法 | 0.16.0 的读法 |
| --- | --- |
| `entry.pluginName`、安装上的 `requires` / `provides` | 从 `entry.plugin` 读 `name` 和契约描述，按需取每项的 `id`。运行上下文仍使用 `metadata.pluginName` |
| `host.explain(id)`、Group 快照上的 `installations` | 在同一份 `host.diagnostics.get()` 快照内，按 `installation` 筛选 `bindings`，按 `groupId` 筛选 `installations` |
| `plan.report.affectedInstallations`、`reasons`、`ImpactReason` | 读 `report.impact`，条目类型为 `InstallationImpact`。`providerChanged` 条目的 `services` 列出引起重启的契约。`apply` 的结果仍有 `affectedInstallations` |
| `report.prepareOrder`、`intent` 和 `execution` | 读 `report.candidates.action` 和 `report.candidates.installations`。`prepare` 给出准备顺序，`declare` 给出停止态的声明。操作中的 `update` 分为 `configure` 或 `replace` |

`host.stateRevision` 标识已提交状态；诊断通知还覆盖提交之间的执行活动。Platform 绑定接入时的 Host 操作，更换 Host 时应先释放旧 Platform。`batchSnapshotNotifications` 只接收操作回调，由各发布者报告订阅失败。

`ConfigurationValidationError.issues` 的 `path` 直接包含字符串或数值。由错误生产方用 `[RecordedFailure.fields]` 声明可公开字段，然后用 `RecordedFailure.capture(error)` 或 `new RecordedFailure(error)` 记录。权限拒绝详情从 `error.fields.manifestName` 和 `error.fields.denied` 读取。诊断可能标记 `truncated` 或 `repeated`，需要完整异常时保留命令的原始拒绝原因。隔离后迟到的失败追加到 Host 诊断。[Core API](../reference/core-api.md)

## 自托管浏览器模块

直接托管 ESM 时，从 import map 移除 `dougong` 和 `@dougongjs/reactive` 的 `#abort-listener` scopes，部署各包的 `dist/` 入口即可。使用打包工具的应用沿用包的 `exports`。[浏览器模块示例](./getting-started.md)
