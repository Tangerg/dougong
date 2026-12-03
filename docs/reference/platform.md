# Platform 规范

`@dougongjs/platform` 仅依赖 `dougong` 的正式公开入口。运行值导出 `createPlatform`、`defineManifest`、`MemoryLoader`、`ImportLoader`、`PermissionSet`、`PlatformError`、`PermissionDeniedError`。

类型导出：`Platform`, `PlatformOptions`, `PlatformStatus`, `Registration`, `RegistrationStatus`, `RegistrationSnapshot`, `PlatformSnapshot`, `Artifact`, `ArtifactInput`, `ArtifactOrigin`, `Catalog`, `Manifest`, `ManifestInput`, `Loader`, `Authorizer`, `AdmissionRequest`, `ActivationOptions`, `ActivationPreviewOptions`, `ActivationPreview`, `ActivationBlocker`, `PlatformErrorCode`

Catalog 在添加 Artifact 时生成冻结的 `artifact.origin`，包含 `kind`、`platformId`、`revision` 和 `manifest`。预览条目、准入请求和 Core Installation 通过 `origin` 传递这个对象。Registration 快照用 `selectedOrigin` 表达选中来源。加载引用和配置由 Artifact 句柄持有。

## 目录、选择、执行

与 Host 操作一样，Platform 与 Catalog 的操作都是独立函数，调用方可以解构或单独传递。

| 入口 | 行为 |
| --- | --- |
| `catalog.add(input)` | 捕获不可变的发行声明和配置 |
| `catalog.get(name, revision)` / `catalog.list()` | 按名称和修订查找，或枚举所有可用 Artifact 的冻结数组 |
| `catalog.remove(artifact)` | 移除发现记录 |
| `registrations()` | 枚举当前可用于命令的 Registration 句柄，返回冻结数组 |
| `select(artifacts)` | 整组接纳选择意图，按输入顺序返回冻结的 Registration 数组 |
| `preview(registrations, { remove })` | 只检查声明数据 |
| `activate(registrations, { remove, signal })` | 准入、加载并编译为一笔 Core Plan |
| `trigger(event, options)` | 从已选 Manifest 派生激活集合 |
| `[Symbol.asyncDispose]()` | 取消待完成激活并移除该 Platform 拥有的执行 |

`PlatformOptions.id` 区分同一 Host 中的交付命名空间。可选 `group` 必须已提交并属于给定 Host。应用代码通过 `PlatformOptions.apiVersion` 提供应用 API 版本，Platform 捕获该版本并校验 `Manifest.apiVersion` 声明的兼容范围。Host 是 Core 的执行边界。

创建 Platform 时捕获 `Loader.load` 和 `Authorizer.authorize`，调用时使用各自的原对象作为 `this`。加载前和最终激活的准入使用同一个捕获的方法。应用可以通过 Authorizer 自己的状态更新策略。

Artifact 的 `origin.revision` 是调用方给定的内容或发行身份；没有依赖时钟生成的版本。复用要求同一已提交 Installation 上的 revision 和经验证的 Manifest 都与选择一致。依赖键、激活事件和权限的声明顺序不影响匹配。Registration 的 `selectionRevision` 用于拒绝过期激活。`activeOrigin` 由 Installation origin 派生，Core 提交通知中已经能够看到正确来源。

Artifact 的配置是安装或更新该发行物时使用的输入，不是持续覆盖 Core 的期望状态。应用通过 Core 单独更新配置后，如果 origin 仍匹配，后续激活会复用该 Installation，保留当前配置。需要交付新的配置时，添加并选择新的 Artifact 修订；Platform 不维护另一份可独立推进的运行配置。

发现与预览是同步操作；选择、激活与触发始终返回 Promise，输入不合法也通过拒绝报告。事件匹配和计划捕获使用同一批已接纳的选择；即使调用方尚未 await，排在触发命令之前的选择也已生效。

`select` 在提交时按下标捕获数组，验证每个 Artifact 来自当前 Catalog、可用且名称互异。Artifact 名称在捕获后固定。排队命令执行时先复核全部 Artifact 的可用性，再写入整批选择。任一成员不合法，整组都不改变选择；空数组不改变任何选择。所有目标都完成选择后才通知诊断订阅者或取消过期操作。其他 Registration 保持原选择，移除须显式提交。接纳后的 Catalog 撤回不会撤销已经选择的意图。

Artifact 和 Registration 是由 Catalog、Platform 分别签发的名义句柄，普通结构对象不能作为这些句柄使用。运行时仍按对象身份检查所属 Catalog 或 Platform；类型标记不能证明某个句柄属于当前实例。Manifest、ArtifactInput 和诊断快照仍是数据声明或只读投影。

## 状态和边界

Platform 状态为 `active/disposing/disposed`。Registration 状态为 `selected/activating/removing/installed/failed/quarantined/removed`，反映选择、正在执行的操作及 Core 执行事实。调用方取消不会覆盖上次实际失败；当前选择激活成功后清除该错误。选择、激活目标及移除列表在入口复制为冻结数组，然后检查每个句柄的归属。

Catalog 的 `add`、`remove` 只在 Platform 为 `active` 时接纳。进入 `disposing` 后，写入同步抛出 `PLATFORM_UNAVAILABLE`，已有 Artifact 仍可查询。Core 接受移除后清空 Catalog；若拒绝移除，原有记录保留，写入随 Platform 一起恢复。

Platform 在登记激活操作时组合调用方信号与操作自己的信号，然后发布激活快照。观察者可以在发布期间撤回请求或关闭 Platform。首个取消来源提供拒绝原因，操作在加载前结束，并完成关闭流程等待的回执。

失败的 Registration 与其诊断快照共享同一份冻结的 `ErrorSnapshot`，JSON 保留消息、错误码和原因链。激活 Promise 向命令调用方传播本次操作的异常。

诊断的 `registrations` 是按名称索引的冻结记录。通过 `snapshot.registrations[name]` 读取，名称不存在时返回 `undefined`。通过 `Object.values(snapshot.registrations)` 枚举。该记录没有原型，允许名称 `__proto__`。

`RegistrationSnapshot` 的 `status` 与 `error` 保持关联：`failed` 必有错误，`selected/installed` 没有错误，`activating/removing/quarantined` 可以保留上次失败。当前快照不包含已移除的 Registration；`execution` 复用 Core `InstallationSnapshot` 的已提交状态范围，或在没有本 Registration 拥有的已提交 Installation 时为 `undefined`。活句柄的独立 getter 不保证跨读取的类型收窄；需要关联判断时，读取并使用同一份快照。

当 `status === "installed"` 时，同一快照的 `activeOrigin` 必为 `ArtifactOrigin`，`execution` 必为 `stopped`、`running` 或 `changing`；类型判别后可以直接读取来源。installed 表示已提交来源与选择一致，不能据此断言执行正在运行。来源与执行状态取自同一 Core Installation 句柄；其他 Registration 状态仍可能保留先前的已提交来源。

`status === "quarantined"` 与 `execution === "quarantined"` 在同一快照中双向成立；此时 `activeOrigin` 仍可能为 `undefined`。`execution === undefined` 时，`activeOrigin` 也必为 `undefined`；执行存在则不保证存在 Artifact 来源。

诊断快照在读取或被订阅观察时物化；没有观察者的连续选择不会反复遍历全部 Registration。未变化的快照保持同一对象身份，无关 Core 活动不会通知 Platform 观察者。订阅从当前状态建立比较基线，释放后保留最终快照并断开运行资源。每个 Registration 的执行状态和来源都读取它绑定的 Installation 句柄；同名的新安装拥有独立身份。

Host 诊断读取属于观察行为。读取失败传给读取方或通知错误报告器；它不能让已经提交的选择、激活返回命令失败，也不能阻止关闭流程取消已接纳的准备工作。

Platform 创建及加载、最终准入期间都会订阅 Host 诊断。关闭观察时先解除对回调和订阅句柄的引用，再执行解绑。调用方持有的诊断视图仍可读取最终快照。

准备结束时，Platform 解绑诊断订阅。解绑抛出的错误会传给调用方。携带本次请求取消原因的失败会保留此前的错误记录。

`Platform.status` 描述可用性，退出结果由 `[Symbol.asyncDispose]()` 返回的同一 Promise 表达。Core 移除完成后，Platform 终止可用性并撤销观察绑定；外部解绑回调读取时，实时状态和诊断快照已经同时反映终态。诊断解绑失败会使该回执拒绝，终态通知仍会投递。重复关闭保留原失败且不重试解绑。Core 移除被拒绝时仍保留原有 `active` 状态及选择，以便处理该拒绝。

预览不执行准入、模块验证、配置验证、Core 绑定与 setup，这些都在激活时执行，因此预览不是运行验证通过的凭证。activate 捕获选择版本与 Artifact 身份，准备完成后再次核对，过期结果不能覆盖新选择。

`ActivationBlocker["code"]` 仅包含发行依赖规划能产生的四种错误：`REGISTRATION_DEPENDENCY_MISSING`、`REGISTRATION_DEPENDENCY_INCOMPATIBLE`、`REGISTRATION_DEPENDENCY_INACTIVE`、`REGISTRATION_CYCLE`。加载、权限和 Core 执行错误不能作为预览 blocker；它们在各自的执行边界报告。

Manifest dependencies 负责发行依赖；Plugin requires 负责真实能力绑定。动态导入图属于 打包器的模块热替换适配器，不能从这两个图猜测。示例 12 展示将 bundler 影响集合提交为一笔激活计划。

同一 schema 校验清单声明并定义输入输出类型。校验通过的 Manifest 由 Core 捕获为不可变数据，Catalog、已提交的 Installation origin 和 Registration 共用这一份清单。以普通数据传入的 origin 仍会经过 Platform 校验。`defineManifest` 接受只读声明，返回值可以直接作为新的 Manifest 输入。合法 Registration 名称在依赖记录中同样有效，包括 `__proto__`、`constructor` 和 `toString`；这些名称按普通依赖边处理。

声明读取、校验及错误格式化失败统一报告 [`MANIFEST_INVALID`](errors.md)，并保留原始 `cause`。Zod 的错误映射和 locale 可能在首次读取失败结果时才执行，因此这部分求值同样属于验证边界。

提交 Core Plan 前，Platform 会为直接安装和更新的 Artifact 请求激活授权。如果该 Plan 还会重启本 Platform 拥有的其他 Artifact，授权使用其已提交的来源。如果无法从已提交的来源恢复匹配的 Manifest，或其 API 范围与当前 Platform 不兼容，整笔变更会在执行前被拒绝。显式将该 Registration 加入激活目标，可按当前选择重新安装。依赖规划失败会记录在本次选中且需要安装或更新的 Registration 上，调用 preview 则只读取状态。Core 接手计划后，如果需要回滚，可能沿用已提交版本原先的准入结果并再次执行其 setup。直接调用 Host 或经其他 Platform 提交的命令也不经过这个 Platform 的准入。

Platform 保留传入的 Loader 和 Authorizer，并在它们自身上调用方法。Loader 直接返回插件声明或解析为声明的 Promise。Platform 捕获声明，并核对插件名与已准入的 Manifest。ImportLoader 读取同一 realm 内 ES 模块的默认导出。MemoryLoader 复制以引用为键的插件声明表。PermissionSet 是声明权限集合的 Authorizer 实现，不提供操作系统隔离。

`ImportLoader` 实现 `Loader<string>`，只接受原始字符串模块定位值，在运行时同样拒绝 `URL` 及其他对象，不执行隐式字符串转换。应用在创建 Artifact 时用 `url.href` 捕获定位值；目标改变应通过新的 Artifact 修订表达。原生模块解析、缓存和求值的取消限制仍然适用，字符串定位值不代表内容完整性或执行隔离保证。见[加载引用示例](../guide/platform.md#在发行声明中捕获模块定位值)。

其他 `Loader<Reference>` 可以定义自己的不透明引用协议，包括对象身份。Platform 不深克隆这种引用；其含义、映射稳定性及完整性保证由对应 Loader 拥有，不能从泛型类型推断。

Authorizer 通过返回或兑现为 `undefined` 批准请求，通过抛错或拒绝 Promise 拒绝请求。两个准入阶段收到其他返回值时都会抛出 TypeError。现有 JavaScript 策略若返回布尔值，应改为条件为假时抛错，条件为真时正常返回。

Core 规划、最终准入、应用或释放期间，新的选择和激活命令以 [`PLATFORM_BUSY`](errors.md) 拒绝。释放 Platform 会取消尚在等待的规划和准入，即使验证器或授权回调本身正在等待这次释放。一旦 Platform 将 Plan 交给 Core 应用，或已开始释放 Core 安装，释放命令也以 [`PLATFORM_BUSY`](errors.md) 拒绝，避免 setup 或清理回调等待自己。此前已接纳的激活仍能完成，交接之前的加载保持并发。

在配置验证或最终准入期间取消，Platform 会结束等待并释放命令占用；迟到的结果不能提交。交给 `host.apply(plan, signal)` 后，调用方信号继续送达 Core。Engine 独占候选清理、实际结算、恢复和隔离，Platform 返回 Core 的真实结果，不用取消原因覆盖恢复失败或隔离错误。提交已经确定后，迟到取消不能改写成功结果。取消不能撤销模块副作用或外部 I/O。已没有已提交 Installation 的 Registration 仍可直接移除。

同一次激活失败所影响的 Registration 共享一份已脱离运行资源的错误快照。最后一个加载等待者离开时，会断开外部 Promise 到 Platform 后续操作的引用；即使适配器永不结束，成功释放后的 Platform 也不会因此保留 Artifact 或加载能力。

即使较早的请求仍在加载，Registration 状态也反映真正交给 Core 执行的命令；Platform 释放期间正在移除的安装显示为 `removing`。Manifest 依赖遍历使用显式栈，环诊断只包含实际闭环。Platform ID、Manifest 名称及依赖名称须为可编码的良构 Unicode。构造时一次捕获 `onError`，按普通函数调用。`onError` 自身的同步异常或拒绝会被忽略，因为 Platform 之下没有更低的报告边界。

激活在排队等待准入或提交期间可以通过 `AbortSignal` 撤回，即使前面的命令仍在等待应用代码。

最终准入期间，其他 Host 命令一旦推进提交版本，本次 Core Plan 即失效。Platform 会取消对授权回调的等待，并在目标 Host 被隔离或 Group 已移除时报告对应的目标错误。如果目标仍然可用，[`ACTIVATION_STALE`](errors.md) 会给出预期版本和当前版本，调用方可以重新激活。

加载授权和模块加载阶段也订阅目标有效性：Group 删除或 Host 隔离立即结束等待，即使适配器永不返回。两者都报告 [`PLATFORM_UNAVAILABLE`](errors.md)，因为 Platform 已永久失去目标，并保留真实失败诊断。加载尚未绑定 Core Plan 的提交版本，所以不相关的 Host 提交不会令共享加载失效。
