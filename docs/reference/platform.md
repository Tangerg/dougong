# Platform 规范

`@dougongjs/platform` 只依赖 `dougong` 的公开入口。用法见[外部插件交付](../guide/platform.md)。

运行值：`createPlatform`、`defineManifest`、`memoryLoader`、`importPlugin`、`allowPermissions`、`PlatformError`、`PermissionDeniedError`。

类型：`Platform`、`PlatformOptions`、`PlatformStatus`、`PlatformSnapshot`、`PlatformErrorCode`、`Registration`、`RegistrationSnapshot`、`Artifact`、`ArtifactInput`、`ArtifactOrigin`、`Catalog`、`Manifest`、`ManifestInput`、`Loader`、`Authorizer`、`AdmissionRequest`、`ActivationOptions`、`ActivationPreviewOptions`、`ActivationPreview`、`ActivationBlocker`。

## 创建

`createPlatform(options)` 的 `PlatformOptions`：

| 字段 | 含义 |
| --- | --- |
| `id` | 同一 Host 中的交付命名空间 |
| `host` | `createHost()` 创建的 Host，激活与释放都通过它提交 |
| `group` | 可选，必须是该 Host 中已提交的 Group |
| `apiVersion` | 应用 API 版本，用于校验 `Manifest.apiVersion` 范围 |
| `load` | `Loader<Reference>`，返回插件声明或其 Promise |
| `authorize` | 可选的 `Authorizer` |

Platform 在创建时捕获 `load` 与 `authorize`；依赖 `this` 的适配器应传入已绑定的方法。Platform 与 Catalog 的操作都是独立函数。

## 入口

| 入口 | 行为 |
| --- | --- |
| `catalog.add(input)` | 捕获不可变的 `ArtifactInput`，返回 `Artifact` |
| `catalog.get(name, revision)`、`catalog.list()` | 按名称与修订查找；按添加顺序列出可用 Artifact |
| `catalog.remove(artifact)` | 撤回发现记录 |
| `sessionSignal()` | 返回当前活动会话的只读取消信号，供应用排队时使用 |
| `registrations()` | 当前 Registration 句柄 |
| `select(artifacts)` | 整组接纳选择，按输入顺序返回 Registration |
| `preview(target, { remove })` | 只检查声明数据，返回 `ActivationPreview` |
| `activate(target, { remove, signal })` | 准入、加载并编译为一笔 Core Plan |
| `[Symbol.asyncDispose]()` | 取消待完成的激活并移除本 Platform 拥有的安装 |

`catalog.list()` 与 `registrations()` 返回冻结数组，成员不变时重复读取返回同一数组。Artifact 与 Registration 是名义句柄，运行时按身份检查归属，普通对象不能冒充。

## Artifact 与选择

`catalog.add` 生成冻结的 `artifact.origin`（`ArtifactOrigin`：`kind`、`platformId`、`revision`、`manifest`），预览、准入请求和 Core Installation 都传递这个对象。`revision` 是调用方给定的内容或发行身份，相同名称与修订不能重复添加。

`select` 在入口捕获数组，执行时验证每个 Artifact 属于当前 Catalog、仍可用且名称互异；任一不合法则整组不变，空数组不改变任何选择。未列出的 Registration 保持原选择，重新选择同名 Artifact 会更新原 Registration。选择修订用于拒绝过期的激活结果。

Artifact 的配置是安装或更新该修订时的输入，不是持续覆盖 Core 的期望状态。已提交 Installation 的修订与 Manifest 都与选择一致时，激活复用它并保留应用通过 Core 修改过的配置；要交付新配置，添加新的修订。

同一选择修订的并发激活共享加载，重试可以复用已成功加载的声明。最后一个等待者取消时，Platform 会中止尚未完成的加载。切换选择或移除 Registration 会结束这次复用。保留 Artifact 句柄不会延长 Platform 的加载缓存寿命。

## 激活

`preview(target)` 与 `activate(target)` 接受 Registration 数组或 Manifest 激活事件名。激活在命令被接纳时匹配事件，因此先排队的选择会生效。选择和激活通过拒绝的 Promise 报告输入错误。

准入顺序：Host 运行时按准备顺序，包括本 Platform 拥有的间接重启安装；Host 停止时按操作顺序。来源无效、API 不兼容或准入拒绝都在 setup 之前终止整次变更。直接调用 Host 或经其他 Platform 提交的命令不经过这个 Platform 的准入。

`ActivationBlocker["code"]` 只包含发行依赖规划的四种错误：`REGISTRATION_DEPENDENCY_MISSING`、`REGISTRATION_DEPENDENCY_INCOMPATIBLE`、`REGISTRATION_DEPENDENCY_INACTIVE`、`REGISTRATION_CYCLE`。加载、权限和 Core 执行错误在各自的执行边界报告。

Core 规划、最终准入、apply 或释放期间，新的选择与激活以 [`PLATFORM_BUSY`](errors.md) 拒绝。Plan 交给 Core 之后，释放 Platform 同样以 `PLATFORM_BUSY` 拒绝，避免回调等待自己。排队中的激活可以通过[同一份 Core 创建的信号](core-api.md#errors)撤回。无效信号会使 `activate` 在入队前以 `TypeError` 拒绝。

最终准入跟随 Core Plan 的 `revisionSignal`：并发提交以 `PLAN_STALE` 中断授权等待，Host 隔离以 `HOST_QUARANTINED` 中断。加载与加载授权阶段在目标 Group 被删除或 Host 隔离时立即以 [`PLATFORM_UNAVAILABLE`](errors.md) 结束，无关的 Host 提交不影响加载。取消回调可以立即读取 `platform.diagnostics.get()`，其中的 Registration 已反映触发取消的 Host 提交。交给 `host.apply(plan, signal)` 后，Platform 返回 Core 的真实结果，不用取消原因覆盖恢复失败或隔离。

同一次激活失败影响的 Registration 共享一份脱离运行资源的错误快照。

## 状态与诊断

调用 `[Symbol.asyncDispose]()` 开始释放时，Platform 从 `active` 进入 `disposing`。只有 `active` 允许写入 Catalog，其他状态下写入同步抛出 `PLATFORM_UNAVAILABLE`。

应用可在提交工作时调用 `platform.sessionSignal()`，把信号传给 `SerialQueue.run`。同一活动会话中的调用返回同一信号。开始释放时信号以 `AbortError` 取消，已排队的工作随之撤回。会话结束后获取信号同步抛出 `PLATFORM_UNAVAILABLE`。若释放在入口被 `PLATFORM_BUSY` 拒绝，当前会话继续有效。

- Core 拒绝移除时，Platform 在新会话中恢复 `active` 并保留原有选择。旧信号保持取消。观察者收到新会话的首次通知时就可以提交工作。解决阻塞原因后可以重新释放，例如等待 Service 借用结束。
- 移除提交后，Platform 进入 `disposed` 并退订 Host 诊断。即使退订抛错，也会保留 `disposed` 状态。后续释放返回同一个 Promise，包括退订失败时的拒绝结果。

如果包装了 Host，`host.diagnostics.subscribe()` 必须返回带同步 `[Symbol.dispose]()` 的订阅。Platform 在建立订阅时捕获一次释放方法。

Registration 状态为 `selected`、`activating`、`removing`、`installed`、`failed`、`quarantined`。`registration.snapshot` 与 `platform.diagnostics.get().registrations[name]` 是同一份冻结快照，移除后两者为 `undefined`。`registrations` 是按名称索引、没有原型的记录，用 `Object.values` 枚举。

`RegistrationSnapshot` 的字段按状态收窄：

| 状态 | 保证 |
| --- | --- |
| `failed` | 必有 `error` |
| `selected`、`installed` | 没有 `error` |
| `installed` | `activeOrigin` 必为 `ArtifactOrigin`，`execution` 为 `stopped`、`running` 或 `changing` |
| `quarantined` | 与 `execution === "quarantined"` 双向成立 |

`execution` 为 `undefined` 时 `activeOrigin` 也为 `undefined`。`installed` 只说明已提交来源与选择一致，不说明正在运行。

调用方取消时，Registration 保留上次实际失败。即使在 `setup` 期间取消，只要 Core 成功恢复，`activate` 仍以原始事务错误拒绝，Registration 不会因此新增失败记录。可用 [`isRestoredCancellation`](core-api.md) 识别这类回执。独立的执行错误和隔离仍按失败处理。当前选择激活成功后清除错误。

快照在读取或被订阅观察时物化，未变化时保持同一对象。改选、激活进度和释放会更新 Platform 诊断。成功重试在这次激活结束时一起清除旧错误。来自 Host 的通知只有在 `host.stateRevision` 或 `host.status` 变化时才触发重新投影。诊断订阅者抛错时交给 `host.reportError`。

## Manifest

`ManifestInput` 定义只读声明，`Manifest` 将带默认值的字段也设为必填。`defineManifest` 只读取一次各字段，在导入前校验名称、版本、权限、激活事件和依赖。校验通过的 Manifest 由 Catalog、已提交的 Installation origin 与 Registration 共用。读取或校验失败报告 [`MANIFEST_INVALID`](errors.md)。读取异常保存在 `cause` 中，字段校验失败会给出字段位置和 `TypeError` 原因。名称须为良构 Unicode。

Manifest `dependencies` 描述发行依赖，Plugin `requires` 描述能力绑定。打包器的动态导入图属于模块热替换适配器，不能从这两个图推断，示例 12 展示了如何把 bundler 的影响集合提交为一次激活。

## Loader 与 Authorizer

| 导出 | 行为 |
| --- | --- |
| `memoryLoader(entries)` | 复制同步可迭代的 `[reference, plugin]` 条目，按引用返回插件声明。空表请传 `[]`，省略参数或传入 null 会抛出 `TypeError` |
| `importPlugin` | `Loader<string>`：导入同一 realm 中 ES 模块的默认导出，拒绝 `URL` 等非字符串定位值 |
| `allowPermissions(grants)` | 从同步可迭代对象复制已授予的权限，生成 `Authorizer`。省略参数时不授予任何权限 |

Platform 捕获加载结果并核对插件名与已准入的 Manifest。其他 `Loader<Reference>` 可以定义自己的不透明引用（包括对象身份），Platform 不克隆也不解释它。

`Authorizer` 接收 `AdmissionRequest`（Artifact 的 `origin` 与 `operation`：`load` 或 `activate`）和 `CancellationSignal`。返回或兑现 `undefined` 表示批准，抛错或拒绝表示拒绝，其他返回值以 TypeError 拒绝。权限拒绝报告为 `PermissionDeniedError`。
