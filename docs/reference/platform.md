# Platform 规范

`@dougongjs/platform` 仅依赖 `dougong` 的正式公开入口。运行值导出 `createPlatform`、`defineManifest`、`memoryLoader`、`importPlugin`、`allowPermissions`、`PlatformError`、`PermissionDeniedError`。

类型导出：`Platform`, `PlatformOptions`, `PlatformStatus`, `Registration`, `RegistrationSnapshot`, `PlatformSnapshot`, `Artifact`, `ArtifactInput`, `ArtifactOrigin`, `Catalog`, `Manifest`, `ManifestInput`, `Loader`, `Authorizer`, `AdmissionRequest`, `ActivationOptions`, `ActivationPreviewOptions`, `ActivationPreview`, `ActivationBlocker`, `PlatformErrorCode`

Catalog 在添加 Artifact 时生成冻结的 `artifact.origin`，包含 `kind`、`platformId`、`revision` 和 `manifest`。预览条目、准入请求和 Core Installation 通过 `origin` 传递这个对象。Registration 快照用 `selectedOrigin` 表达选中来源。加载引用和配置由 Artifact 句柄持有。

## 目录、选择、执行

与 Host 操作一样，Platform 与 Catalog 的操作都是独立函数，调用方可以解构或单独传递。

| 入口 | 行为 |
| --- | --- |
| `catalog.add(input)` | 捕获不可变的发行声明和配置 |
| `catalog.get(name, revision)` / `catalog.list()` | 按名称和修订查找，或按添加顺序返回包含所有可用 Artifact 的冻结数组 |
| `catalog.remove(artifact)` | 移除发现记录 |
| `registrations()` | 枚举当前可用于命令的 Registration 句柄，返回冻结数组 |
| `select(artifacts)` | 整组接纳选择意图，按输入顺序返回冻结的 Registration 数组 |
| `preview(target, { remove })` | 只检查声明数据 |
| `activate(target, { remove, signal })` | 准入、加载并编译为一笔 Core Plan |
| `[Symbol.asyncDispose]()` | 取消待完成激活并移除该 Platform 拥有的执行 |

`PlatformOptions.id` 区分同一 Host 中的交付命名空间。可选 `group` 必须已提交并属于给定 Host。应用代码通过 `PlatformOptions.apiVersion` 提供应用 API 版本，Platform 捕获该版本并校验 `Manifest.apiVersion` 声明的兼容范围。`PlatformOptions.host` 是 `createHost()` 创建的 Core Host，激活与释放都通过它提交。

Platform 在创建时捕获独立的 `load` 和 `authorize` 函数。两个准入阶段调用同一授权函数。应用可在闭包内读取当前策略。若适配器依赖 `this`，创建 Platform 时传入已绑定的方法。

Artifact 的 `origin.revision` 是调用方给定的内容或发行身份；没有依赖时钟生成的版本。复用要求同一已提交 Installation 上的 revision 和经验证的 Manifest 都与选择一致。依赖键、激活事件和权限的声明顺序不影响匹配。选择修订用于拒绝过期激活。Registration 快照的 `activeOrigin` 由 Installation origin 派生，Core 提交通知中已经能够看到正确来源。

Artifact 的配置是安装或更新该发行物时使用的输入，不是持续覆盖 Core 的期望状态。应用通过 Core 单独更新配置后，如果 origin 仍匹配，后续激活会复用该 Installation，保留当前配置。需要交付新的配置时，添加并选择新的 Artifact 修订；Platform 不维护另一份可独立推进的运行配置。

`preview(target)` 与 `activate(target)` 都接受 Registration 句柄数组或 Manifest 激活事件名。预览同步匹配当前选择。激活在提交请求时捕获句柄数组，在命令接纳时匹配事件，因此先排队的选择会生效。选择和激活都返回 Promise，输入错误通过拒绝报告。

`select` 在提交时按下标捕获数组，验证每个 Artifact 来自当前 Catalog、可用且名称互异。Artifact 名称在捕获后固定。排队命令执行时先复核全部 Artifact 的可用性，再写入整批选择。任一成员不合法，整组都不改变选择；空数组不改变任何选择。所有目标都完成选择后才通知诊断订阅者或取消过期操作。其他 Registration 保持原选择，移除须显式提交。接纳后的 Catalog 撤回不会撤销已经选择的意图。

Artifact 和 Registration 是由 Catalog、Platform 分别签发的名义句柄，普通结构对象不能作为这些句柄使用。运行时仍按对象身份检查所属 Catalog 或 Platform；类型标记不能证明某个句柄属于当前实例。Manifest、ArtifactInput 和诊断快照仍是数据声明或只读投影。

## 状态和边界

Platform 状态为 `active/disposing/disposed`。Registration 状态为 `selected/activating/removing/installed/failed/quarantined`，反映选择、正在执行的操作及 Core 执行事实。调用方取消不会覆盖上次实际失败；当前选择激活成功后清除该错误。选择、激活目标及移除列表在入口复制为冻结数组，然后检查每个句柄的归属。

Catalog 的 `add`、`remove` 只在 Platform 为 `active` 时接纳。进入 `disposing` 后，写入同步抛出 `PLATFORM_UNAVAILABLE`，已有 Artifact 仍可查询。Core 接受移除后清空 Catalog；若拒绝移除，原有记录保留，写入随 Platform 一起恢复。

Platform 在登记激活操作时组合调用方信号与操作自己的信号，然后发布激活快照。观察者可以在发布期间撤回请求或关闭 Platform。首个取消来源提供拒绝原因，操作在加载前结束，并完成关闭流程等待的回执。

通过 `registration.snapshot` 或 `platform.diagnostics.get().registrations[name]` 读取同一份冻结快照。移除注册后，两处均返回 `undefined`。此前保存的快照保留当时的状态、错误及原因。

诊断的 `registrations` 是按名称索引的冻结记录。通过 `snapshot.registrations[name]` 读取，名称不存在时返回 `undefined`。通过 `Object.values(snapshot.registrations)` 枚举。该记录没有原型，允许名称 `__proto__`。

`RegistrationSnapshot` 的 `status` 与 `error` 保持关联：`failed` 必有错误，`selected/installed` 没有错误，`activating/removing/quarantined` 可以保留上次失败。当前快照不包含已移除的 Registration；`execution` 复用 Core `InstallationSnapshot` 的已提交状态范围，或在没有本 Registration 拥有的已提交 Installation 时为 `undefined`。保存一次读取的快照即可按状态收窄相关字段。

当 `status === "installed"` 时，同一快照的 `activeOrigin` 必为 `ArtifactOrigin`，`execution` 必为 `stopped`、`running` 或 `changing`；类型判别后可以直接读取来源。installed 表示已提交来源与选择一致，不能据此断言执行正在运行。来源与执行状态取自同一 Core Installation 句柄；其他 Registration 状态仍可能保留先前的已提交来源。

`status === "quarantined"` 与 `execution === "quarantined"` 在同一快照中双向成立；此时 `activeOrigin` 仍可能为 `undefined`。`execution === undefined` 时，`activeOrigin` 也必为 `undefined`；执行存在则不保证存在 Artifact 来源。

诊断快照在读取或被订阅观察时物化；没有观察者的连续选择不会反复遍历全部 Registration。未变化的快照保持同一对象身份，无关 Core 活动不会通知 Platform 观察者。订阅从当前状态建立比较基线，释放后保留最终快照并断开运行资源。每个 Registration 的执行状态和来源都读取它绑定的 Installation 句柄；同名的新安装拥有独立身份。

Registration 状态来自绑定的 Installation、Host 状态和目标分组，它们只随 `host.stateRevision` 或 `host.status` 变化。Platform 在 Host 通知时和每次读取前比较这两个值，因此借用等提交之间的执行活动既不通知 Platform 观察者，也不重新投影 Registration，Host 快照也保持惰性。观察失败传给读取方或通知错误报告器。

Platform 在生命周期内持有一个 Host 诊断订阅。等待中的加载共用这份订阅来观察目标 Group 和 Host。释放 Platform 时解绑订阅，保留最终诊断快照。

解绑抛出的错误由释放 Platform 的调用方接收。调用方取消请求时，Registration 保留原有错误记录。

`Platform.status` 描述可用性，退出结果由 `[Symbol.asyncDispose]()` 返回的同一 Promise 表达。Core 移除完成后，Platform 终止可用性并撤销观察绑定；外部解绑回调读取时，实时状态和诊断快照已经同时反映终态。诊断解绑失败会使该回执拒绝，终态通知仍会投递。重复关闭保留原失败且不重试解绑。Core 移除被拒绝时仍保留原有 `active` 状态及选择，以便处理该拒绝。

预览不执行准入、模块验证、配置验证、Core 绑定与 setup，这些都在激活时执行，因此预览不是运行验证通过的凭证。activate 捕获选择版本与 Artifact 身份，准备完成后再次核对，过期结果不能覆盖新选择。

`ActivationBlocker["code"]` 仅包含发行依赖规划能产生的四种错误：`REGISTRATION_DEPENDENCY_MISSING`、`REGISTRATION_DEPENDENCY_INCOMPATIBLE`、`REGISTRATION_DEPENDENCY_INACTIVE`、`REGISTRATION_CYCLE`。加载、权限和 Core 执行错误不能作为预览 blocker；它们在各自的执行边界报告。

Manifest dependencies 负责发行依赖；Plugin requires 负责真实能力绑定。动态导入图属于 打包器的模块热替换适配器，不能从这两个图猜测。示例 12 展示将 bundler 影响集合提交为一笔激活计划。

同一 schema 校验清单声明并定义输入输出类型。校验通过的 Manifest 由 Core 捕获为不可变数据，Catalog、已提交的 Installation origin 和 Registration 共用这一份清单。以普通数据传入的 origin 仍会经过 Platform 校验。`defineManifest` 接受只读声明，返回值可以直接作为新的 Manifest 输入。合法 Registration 名称在依赖记录中同样有效，包括 `__proto__`、`constructor` 和 `toString`；这些名称按普通依赖边处理。

声明读取、校验及错误格式化失败统一报告 [`MANIFEST_INVALID`](errors.md)，并保留原始 `cause`。Zod 的错误映射和 locale 可能在首次读取失败结果时才执行，因此这部分求值同样属于验证边界。

Platform 按 Core 规划时捕获的候选来源请求授权。Host 运行时按准备顺序准入，其中包括本 Platform 拥有的间接重启安装。Host 停止时按操作顺序准入新增与替换声明。计划已失效时先返回版本信号的原因。来源无效、API 不兼容或准入被拒均在 setup 前终止整次变更。显式选择受影响的 Registration 可以恢复其选中的 Artifact。依赖规划失败会记录在本次选中且需要安装或更新的 Registration 上，调用 preview 则只读取状态。Core 接手计划后，如果需要回滚，可能沿用已提交版本原先的准入结果并再次执行其 setup。直接调用 Host 或经其他 Platform 提交的命令也不经过这个 Platform 的准入。

加载函数返回插件声明或解析为声明的 Promise。Platform 捕获声明，并核对插件名与已准入的 Manifest。`importPlugin` 读取同一 realm 内 ES 模块的默认导出，`memoryLoader` 按引用复制插件声明表。`allowPermissions` 根据应用授予的权限生成授权函数。

`importPlugin` 实现 `Loader<string>`，只接受原始字符串模块定位值，在运行时同样拒绝 `URL` 及其他对象，不执行隐式字符串转换。应用在创建 Artifact 时用 `url.href` 捕获定位值；目标改变应通过新的 Artifact 修订表达。原生模块解析、缓存和求值的取消限制仍然适用，字符串定位值不代表内容完整性或执行隔离保证。见[加载引用示例](../guide/platform.md#在发行声明中捕获模块定位值)。

其他 `Loader<Reference>` 可以定义自己的不透明引用协议，包括对象身份。Platform 不深克隆这种引用；其含义、映射稳定性及完整性保证由对应 Loader 拥有，不能从泛型类型推断。

Authorizer 通过返回或兑现为 `undefined` 批准请求，通过抛错或拒绝 Promise 拒绝请求。两个准入阶段收到其他返回值时都会抛出 TypeError。现有 JavaScript 策略若返回布尔值，应改为条件为假时抛错，条件为真时正常返回。

一次激活会同时调用它的所有 Loader，随后同时发起所有 `activate` 准入。第一个失败会结束其余等待，并成为这次激活的错误。需要逐个决定的 Authorizer（例如弹窗询问用户）应自行串行化调用。

Core 规划、最终准入、应用或释放期间，新的选择和激活命令以 [`PLATFORM_BUSY`](errors.md) 拒绝。释放 Platform 会取消尚在等待的规划和准入，即使验证器或授权回调本身正在等待这次释放。一旦 Platform 将 Plan 交给 Core 应用，或已开始释放 Core 安装，释放命令也以 [`PLATFORM_BUSY`](errors.md) 拒绝，避免 setup 或清理回调等待自己。此前已接纳的激活仍能完成，交接之前的加载保持并发。

在配置验证或最终准入期间取消，Platform 会结束等待并释放命令占用；迟到的结果不能提交。交给 `host.apply(plan, signal)` 后，调用方信号继续送达 Core。Engine 独占候选清理、实际结算、恢复和隔离，Platform 返回 Core 的真实结果，不用取消原因覆盖恢复失败或隔离错误。提交已经确定后，迟到取消不能改写成功结果。取消不能撤销模块副作用或外部 I/O。已没有已提交 Installation 的 Registration 仍可直接移除。

同一次激活失败所影响的 Registration 共享一份已脱离运行资源的错误快照。最后一个加载等待者离开时，会断开外部 Promise 到 Platform 后续操作的引用；即使适配器永不结束，成功释放后的 Platform 也不会因此保留 Artifact 或加载能力。

即使较早的请求仍在加载，Registration 状态也反映真正交给 Core 执行的命令；Platform 释放期间正在移除的安装显示为 `removing`。Manifest 依赖遍历使用显式栈，环诊断只包含实际闭环。Platform ID、Manifest 名称及依赖名称须为可编码的良构 Unicode。诊断订阅者抛错时，Platform 调用 `host.reportError(error)`。同一 Host 上的各个 Platform 共用 `HostOptions.onError`。回调抛错或拒绝时，Host 日志收到包含两项错误的 `AggregateError`。

激活在排队等待准入或提交期间可以通过 `AbortSignal` 撤回，即使前面的命令仍在等待应用代码。

最终准入跟随 Core Plan 的 `revisionSignal`。并发提交（包括移除目标 Group）会以 `PLAN_STALE` 中断授权等待，并给出基线版本和使其过期的版本。Host 隔离会以 `HOST_QUARANTINED` 中断等待。再次激活时会在加载前检查目标。

加载授权和模块加载阶段也订阅目标有效性：Group 删除或 Host 隔离立即结束等待，即使适配器永不返回。两者都报告 [`PLATFORM_UNAVAILABLE`](errors.md)，因为 Platform 已永久失去目标，并保留真实失败诊断。加载尚未绑定 Core Plan 的提交版本，所以不相关的 Host 提交不会令共享加载失效。
