# 升级指南

把应用使用的 Dougong 包一起升级到同一个版本，再运行类型检查和测试。

## 从 0.25 升级

| 以前 | 现在 |
| --- | --- |
| 监听者写入 signal 后立即生效 | 这一轮的监听者都运行之后才生效，见[在监听者中写入](./reactive.md#writing) |
| `use` 的回调返回 Promise 以外的可等待对象时，原样返回 | 返回它的 Promise，借用持续到它结束 |
| 声明和清单在安装之后仍随传入的对象变化 | 在 `install`、`replace` 和 `select` 时记下 |
| `ArtifactOrigin` 的 `platform` | 删除。Installation 的 id 以 Platform 的 `id` 开头 |

## 从 0.24 及更早的版本升级

0.25 重新设计了公开 API。`dougong/contracts` 中的函数保持不变。

### 变更

| 以前 | 现在 |
| --- | --- |
| `const change = host.change()`，`change.install(id, …)`，`host.plan(change)` | `host.plan([install(id, …)])` |
| `change.replace`、`configure`、`remove`，参数是 Installation 句柄 | `replace`、`configure`、`remove`，参数是 id |
| `host.installation(id)` | `host.diagnostics.get().installations` 中的一项 |
| `plan.report` | `plan.changes` 与 `plan.bindings` |
| `apply` 返回 `ApplyResult` | 没有返回值，从 `host.diagnostics` 读取 |
| `change.group`、`host.group` | 应用为一组 id 生成编辑，见[示例 06](https://github.com/Tangerg/dougong/blob/main/examples/src/06-workspaces.ts) |
| `definePlugin` 返回新的对象，类型 `PluginAuthoring` | 原样返回，类型 `Plugin` |
| `captureConfiguration`、`describePlugin` | 删除。配置是可以用 `structuredClone` 复制的数据，声明是普通对象 |

### 使用 Service 与贡献

| 以前 | 现在 |
| --- | --- |
| `host.useSync(service, callback)` | `host.use(service, callback)`，同步回调同步返回 |
| `view.retain(entry)`、`retainContributions` | 直接读取 `entry.value`，执行其中的函数用 `view.use` |
| `host.instances` | `host.inspect()` |
| `host.status`、`host.stateRevision` | `host.diagnostics.get()` 的 `status` 与 `revision` |
| `SnapshotView` | `Readable` |

### 资源与取消

公开 API 不再使用 `Symbol.dispose` 和 `Symbol.asyncDispose`，因此可以直接在 WebKit 中运行。

| 以前 | 现在 |
| --- | --- |
| `subscribe`、`events.on`、`spawn`、`observe` 返回 Disposable | 返回结束它的函数 |
| `contribution[Symbol.dispose]()` | `contribution.remove()` |
| `child[Symbol.asyncDispose]()` | `child.dispose()` |
| `host[Symbol.asyncDispose]()` | `host.stop()` |
| `lifetime.use(resource)` | `lifetime.defer(() => resource.close())` |
| `await lifetime.acquire(open)` | `const resource = await open(lifetime.signal)`，再 `defer` |
| `lifetime.run(task)` | `lifetime.track(task)` |
| `lifetime.interrupt(callback)` | `lifetime.signal.addEventListener("abort", callback)` |
| `CancellationSignal`、`createCancellation()` | `AbortSignal`、`new AbortController()` |
| `isRestoredCancellation` | `isCancellationReason`，被取消的命令以中止的原因拒绝 |
| `shutdownDeadline`、`restorationDeadline` | 应用用 `waitForResult` [限制等待时间](./transactions.md#stop) |

### 错误

- `details.failures` 列出命令中的每个失败，`cause` 是原始错误。不再有 `details.outcome`、`details.phase` 和 `RecordedFailure`。
- `EVENT_BEFORE_COMMIT` 改为 `INSTANCE_NOT_RUNNING`。
- `PLAN_FOREIGN` 与 `PLAN_CONSUMED` 改为 `PLAN_STALE`。失败的命令不消耗 Plan。
- `INSTALLATION_UNCOMMITTED` 改为 `INSTALLATION_MISSING`。
- `ConfigurationValidationError` 改为 `CONFIGURATION_INVALID` 的 `details.issues`。

### Reactive

| 以前 | 现在 |
| --- | --- |
| `batch` 中读到写入之前的值 | 写入立即生效，只有通知等到 `batch` 结束 |
| 监听者的错误抛给写入者 | 成为未处理的 Promise 拒绝 |
| 类型 `Signal` | `Readable` |
| `observe` 从 `@dougongjs/reactive` 导入 | 从 `dougong` 导入，第一个参数是 Lifetime |
| `bridge(owner, source)` | `const [value, close] = bridge(source)` |

### Platform

| 以前 | 现在 |
| --- | --- |
| `platform.select([platform.catalog.add(input)])` | `platform.select(input)` |
| `platform.registrations()`、`registration.snapshot` | `platform.diagnostics` |
| `platform.activate("startup")` | `platform.deliver({ event: "startup" })` |
| `platform.activate([registration], { remove })` | `platform.deliver({ install: [name], remove: [name] })` |
| `memoryLoader(entries)` | `(reference) => modules[reference]` |
| `allowPermissions(["files:read"])` | `allowPermissions("files:read")` |
| Artifact 的 `configuration` | `createPlatform` 的 `configure` 选项 |
| `platform[Symbol.asyncDispose]()` | 不需要。卸载用 `deliver({ remove })` |
| `PlatformError`、`PermissionDeniedError` | `DougongError` 的[错误码](../reference/errors.md#platform) |

### dougong/advanced

这个入口已删除。`waitForResult` 从 `dougong` 导入，`SnapshotPublisher` 与 `batchSnapshotNotifications` 改用 `signal` 与 `batch`。其余工具由应用自己实现。

## 更早的版本

以前的文档随源码标签保存，例如 [0.24.1 的文档](https://github.com/Tangerg/dougong/tree/v0.24.1/docs)。
