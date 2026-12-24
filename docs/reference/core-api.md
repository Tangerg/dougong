# Core API

用法见指南，这里列出每个导出的含义。

## 函数

| `dougong` | 作用 |
| --- | --- |
| `createHost(options?)` | 创建一个停止的 `Host` |
| `definePlugin(plugin)` | 原样返回声明，帮助推断类型 |
| `capturePlugin(value)` | 检查运行时取得的插件声明，返回冻结的副本。不是插件声明时抛出 `PLUGIN_INVALID` |
| `install(id, declaration)`、`replace(id, declaration)`、`configure(id, configuration)`、`remove(id)` | 描述[变更](../guide/transactions.md)中的一个 `Edit` |
| `observe(lifetime, source, observer)` | [随值重建资源](../guide/lifetime.md#observe) |
| `waitForResult(signal, start)` | 等待 `start(signal)` 的结果，中止时不再等待 |
| `isCancellationReason(signal, error)` | 错误是否来自这次中止 |

| `dougong/contracts` | 得到 |
| --- | --- |
| `service<T>(id)` | `Service<T>` |
| `optional(service)` | `OptionalService<T>` |
| `extensionPoint<T>(id)` | `ExtensionPoint<T>` |
| `event<T>(id)` | `Event<T>` |

`Requirement` 与 `Provision` 是可以写进 `requires` 与 `provides` 的 Contract，`ContractValue<C>` 取出一个 Contract 的值类型。

## Host

| `HostOptions` | 含义 |
| --- | --- |
| `name` | 出现在诊断和插件的 `metadata` 中，默认为 `"host"` |
| `log(record)` | 接收插件的日志。`HostLogRecord` 包含 `level`、`message`、`details` 和 `instance` |
| `onError(failure)` | 接收没有调用者在等待的 `Failure` |

| `Host` | 作用 |
| --- | --- |
| `plan(edits, signal?)` | 检查一组编辑，返回 `Plan` |
| `apply(plan, signal?)` | 执行 `Plan` |
| `start(signal?)`、`stop()` | 启动、停止全部插件。已经处于该状态时什么都不做 |
| `use(service, callback)` | 在回调期间借用 Service，返回回调的结果 |
| `contributions(point)` | 返回扩展点的 `ContributionView`。同一个 Contract 对象得到同一个视图 |
| `diagnostics` | `Readable<HostSnapshot>` |
| `inspect()` | 列出仍持有资源的 Instance |

`Edit` 记下声明当时的内容，只能由上面的函数产生。其中的配置用 `copyConfiguration()` 读取，每次得到一份新的副本。

`Plan` 包含 `revision`、`changes` 和 `bindings`。`changes` 中每个 `PlannedChange` 有 `installation`、`kind`，以及插件变更前后的来源 `previousOrigin` 和 `origin`。没有安装或没有写明来源时，它们是 `undefined`。重启的还有 `causes`，每个 `RestartCause` 包含 `contract`、`previousProvider` 和 `provider`，可选的 Service 可能没有提供者。

## 诊断

| `HostSnapshot` | 含义 |
| --- | --- |
| `name` | Host 的名称 |
| `status` | `stopped`、`starting`、`running`、`changing`、`stopping` 或 `quarantined` |
| `revision` | 提交的次数 |
| `installations` | 每个 `InstallationSnapshot` 包含 `id`、`pluginName`、`origin`、`status` 和正在运行的 `generation` |
| `bindings` | 每个 `Binding` 说明 `installation` 使用的 `contract` 来自哪个 `provider`，可选的 Service 可能没有提供者 |
| `failures` | 上一个命令的失败 |

`inspect()` 返回的 `InstanceSnapshot` 包含 `installation`、`generation` 和 `lifetime`。`LifetimeSnapshot` 包含：

| 字段 | 含义 |
| --- | --- |
| `label` | 名称 |
| `phase` | `LifetimePhase`：`active`、`disposing`、`disposed`，或没能释放全部资源的 `quarantined` |
| `work` | 尚未结束的工作数 |
| `cleanups` | 尚未结束的清理函数数 |
| `error` | 清理失败的原因 |
| `children` | 尚未结束的子 Lifetime |

`disposing` 的 Lifetime 先等 `children`，再等 `work`，最后逐个等待清理函数。前两者都没有时，正在运行的是按登记顺序的第 `cleanups` 个。

## 插件

| `PluginContext` | 内容 |
| --- | --- |
| `dependencies` | `requires` 声明的 Service 和扩展点视图 |
| `lifetime` | `LifetimeContext`：`signal`、`defer`、`track`、`spawn`、`child`。`child` 返回的 `ChildLifetime` 还有 `dispose()` |
| `events` | `EventOperations`：`on(event, listener, lifetime?)` 与 `emit(event, payload)` |
| `contributions` | `ContributionOperations`：`add(point, key, value, lifetime?)`，返回可以 `update` 和 `remove` 的 `Contribution` |
| `logger` | `Logger`：`debug`、`info`、`warn`、`error` |
| `metadata` | `InstanceMetadata`：`hostName`、`installationId`、`pluginName`、`generation` |

`ContributionView<T>` 是 `ContributionEntry<T>` 数组的 `Readable`，另有 `use(entry, callback)`。每个条目包含 `installation`、`key` 和 `value`。

编写通用代码时会用到这些类型：

| 类型 | 含义 |
| --- | --- |
| `Plugin`、`AnyPlugin` | 类型完整的声明，与任意插件的声明 |
| `InstallationDeclaration` | `install` 与 `replace` 接受的声明 |
| `ConfigurationInput` | 插件接受的配置 |
| `PlainData` | `origin` 可以使用的数据：基本值，以及由它们组成的数组和普通对象 |
| `Requirements`、`Provisions` | `requires` 与 `provides` |
| `ResolvedRequirement`、`ResolvedRequirements` | `setup` 得到的依赖 |
| `ProvidedServices` | `setup` 必须返回的值 |
| `CallbackResult` | `use` 和 `track` 返回的值。回调的结果可以等待时，是它的 Promise |
| `EventArguments`、`Cleanup` | 事件的负载参数，清理函数 |
| `Readable` | 与 `@dougongjs/reactive` 导出的相同 |

## 错误 {#errors}

应用可以处理的错误是 `DougongError`，用 [`code`](./errors.md) 区分，`cause` 是原始错误。`details` 的类型是 `ErrorDetails`：

| 字段 | 含义 |
| --- | --- |
| `installations` | 与错误有关的 Installation |
| `contract` | 与错误有关的 Contract id |
| `failures` | 命令中的每个 `Failure`，包含 `installation` 和 `error` |
| `issues` | 配置 schema 报告的问题 |
