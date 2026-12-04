# 错误码

`DougongError` 提供错误码、不可变的 `details` 和可选的原始 `cause`。`ConfigurationValidationError.code` 固定为 `CONFIGURATION_INVALID`，`issues` 列出校验问题。`PlatformError` 保留传入的 `PlatformErrorCode` 字面量类型。`PermissionDeniedError.code` 固定为 `PERMISSION_DENIED`，`fields.manifestName` 和 `fields.denied` 标明被拒的清单和权限。

`DougongError` 构造时校验声明的详情字段。修订号必须是非负安全整数，安装列表和依赖路径的成员必须是字符串。未知字段或无效值会抛出 TypeError。记录外部错误时忽略无效的详情字段。

直接捕获的 `PermissionDeniedError` 与 Registration 诊断均从 `error.fields` 读取被拒绝的权限和清单名称。自定义 Error 将要公开的文本放在自身的 `[RecordedFailure.fields]` 数据属性中。`RecordedFailure.capture(error)` 捕获该记录的字符串字段和数组中的字符串，嵌套错误也遵循同一约定。

如果读取某个外部错误的属性时抛出异常，其诊断节点记为 `UnreadableError`。命令仍交付原始失败，可读的父错误和同级错误仍可检查。

`details.outcome` 区分 rejected、restored、quarantined。Promise 正常完成即成功，`ApplyResult` 只返回状态修订与影响安装；无须用固定字段再次判断成功。`ErrorSnapshot` 保存可序列化数据。需要可抛出的记录时可以构造 `RecordedFailure`。参数与协议误用可能抛 TypeError；取消服从所属 AbortSignal，并不等于成功提交。

命令异常保留完整校验问题。诊断按捕获额度复制问题和路径。有限数字键保持数值，其他数字和符号转为文本。例如 `[{ key: "port" }, 2]` 变为 `["port", 2]`。

诊断可读取其他 Realm 的原生异常及抑制异常的两个分支。每个异常首次出现时展开，再次遇到时保留名称、消息、可选错误码及 `repeated: true`，循环引用同样处理。整份捕获共用 256 个条目和 65,536 个 UTF-16 码元的应用文本。错误节点、列表项和自定义字段键各占一个条目。因额度省略数据时，根快照带有 `truncated: true`。命令抛出的原始异常保留完整数据。

`ErrorSnapshot` 中的 `error` 与 `suppressed` 总是同时存在或同时缺省。检查 `snapshot.error !== undefined` 后，两条分支均可作为 `ErrorSnapshot` 读取；原错误只提供其中一个字段时，诊断不将它解释为抑制关系。

贡献视图列出最近一次发布的 ID。提供方仍可借用时，待发布的更新继续对外提供上次发布的值。条目尚未发布、已撤回或提供方已封闭时，`view.retain(id)` 返回 `undefined`，`view.use(id, callback)` 以 `CONTRIBUTION_UNAVAILABLE` 拒绝。订阅发布通知后可重新读取。若读取方自己的视图已关闭，两个入口都报告 `LIFETIME_DISPOSED`。

从 `host.diagnostics.get().error?.errors` 读取隔离期间报告的各次失败。迟到的失败追加到同一列表，每次失败保留自己的原因链。先前取得的快照继续持有原列表和条目。整个隔离记录共用一份诊断额度。

| 错误码 | 含义与处理 |
| --- | --- |
| `ACTIVATION_FAILED` | 激活执行失败；检查 cause 与 Core 的结构化执行结果。 |
| `ACTIVATION_STALE` | 加载期间，原计划复用的 Installation 已改变。再次激活以加载其模块。 |
| `API_INCOMPATIBLE` | Artifact 要求的应用 API 范围不匹配。 |
| `ARTIFACT_DUPLICATE` | 相同名称与 revision 已存在；使用真正的新发行身份。 |
| `ARTIFACT_IDENTITY` | 加载的 Plugin 身份与 Manifest 不一致，或 Platform 在间接重启前无法识别已提交的 Artifact。 |
| `ARTIFACT_UNAVAILABLE` | Artifact 不属于可用 Catalog 或已被移除。 |
| `CHANGE_CONFLICT` | 同一变更声明包含冲突意图。 |
| `CHANGE_CONSUMED` | ChangeSet 已经规划过；请暂存新的 ChangeSet。 |
| `CHANGE_FOREIGN` | ChangeSet 不属于该 Host。 |
| `CONFIGURATION_INVALID` | Standard Schema 验证失败，读取 issues 修正输入。 |
| `CONTRACT_CONFLICT` | 同一 Contract ID 被赋予不同契约类别。 |
| `CONTRIBUTION_UNAVAILABLE` | 借用的贡献尚未发布、已撤回或提供方已封闭，或选择期间来源再次发布。收到发布通知后重新读取。 |
| `EVENT_BEFORE_COMMIT` | 候选 setup 尚未提交，不能向外广播事件。 |
| `GROUP_CONFLICT` | 分组 ID 或声明重复冲突。 |
| `GROUP_FOREIGN` | Group 句柄不属于该 Host。 |
| `GROUP_UNCOMMITTED` | 变更要移除、扩展或安装到的 Group 句柄在结果状态中未提交。 |
| `HOST_BUSY` | 正在转换或受影响代次仍有前台借用；等待工作完成，基线未变时可重用尚未消费的 Plan。 |
| `HOST_QUARANTINED` | 整个 Host 已终止可用性；检查 status、error 与 unresolved，按[隔离处置流程](../guide/transactions.md#quarantine) 处理。 |
| `INSTALLATION_CONFLICT` | 安装 ID 或声明重复冲突。 |
| `INSTALLATION_FOREIGN` | Installation 句柄不属于该 Host。 |
| `INSTALLATION_UNCOMMITTED` | 变更要更新或移除的 Installation 句柄未提交：它可能已被移除，也可能仍待定于另一个变更中。 |
| `LIFETIME_DISPOSED` | 资源所有者已封闭，不能接收新的资源或任务。 |
| `MANIFEST_INVALID` | 发行声明不符合 Manifest 协议。 |
| `MODULE_INVALID` | 模块没有提供有效的 Plugin 声明。 |
| `MODULE_LOAD_FAILED` | Loader 失败；检查 cause 和输入 Reference。 |
| `PERMISSION_DENIED` | 准入策略拒绝权限；检查 denied 与当前策略。 |
| `PLAN_CONSUMED` | Plan 已经使用过，必须生成新计划。 |
| `PLAN_FOREIGN` | Plan 没有由此 Host 签发。 |
| `PLAN_STALE` | 计划的基线版本已过期；重新规划。 |
| `PLATFORM_BUSY` | 最终激活转换或释放正在执行；待返回后再发起新的 Platform 变更。 |
| `PLATFORM_UNAVAILABLE` | Platform 或 Catalog 已不可用，或目标已失效：Host 已被隔离，或 Platform 的 Group 已被移除。 |
| `PROVIDES_INVALID` | setup 返回值无法读取、结构不合法，或返回的服务别名与 provides 声明不一致。读取该错误的 `details.installation` 可定位出错的安装；捕获输出时抛出的原始错误保留在 `cause`。 |
| `REGISTRATION_CYCLE` | 选择的发行依赖图包含循环。 |
| `REGISTRATION_DEPENDENCY_INACTIVE` | 所需发行依赖没有可激活的选择。 |
| `REGISTRATION_DEPENDENCY_INCOMPATIBLE` | 依赖选择的版本不满足 Manifest 范围。 |
| `REGISTRATION_DEPENDENCY_MISSING` | 缺少 Manifest 声明的发行依赖。 |
| `REGISTRATION_FOREIGN` | Registration 句柄属于另一个 Platform。 |
| `REGISTRATION_UNAVAILABLE` | Registration 已不再被此 Platform 选择。 |
| `SELECTION_SUPERSEDED` | 等待期间用户选择已更新；旧结果不能覆盖它。 |
| `SERVICE_CONFLICT` | 同一装配域存在重复 Service 提供者。 |
| `SERVICE_CYCLE` | 必需 Service 绑定形成循环。 |
| `SERVICE_MISSING` | 缺少必需 Service 的提供者。 |
| `SERVICE_UNAVAILABLE` | 当前没有可借用的已提交 Service 代次。 |
| `SHUTDOWN_TIMEOUT` | 退出等待超时，底层义务仍可继续存在。 |
| `TRANSITION_FAILED` | 执行转换失败；通过 details.outcome 和 cause 判断恢复结果。 |
