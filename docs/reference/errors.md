# 错误码

`DougongError` 提供 `code`、不可变的 `details` 和可选的原始 `cause`。`details.outcome` 区分 `rejected`、`restored`、`quarantined`，其余字段见 [`ErrorDetails`](./core-api.md#errors)。`ConfigurationValidationError` 的 `code` 为 `CONFIGURATION_INVALID`，`issues` 保留完整的校验问题。`PlatformError` 保留 `PlatformErrorCode` 字面量类型；`PermissionDeniedError` 的 `code` 为 `PERMISSION_DENIED`，`fields.manifestName` 与 `fields.denied` 标明被拒的清单和权限。参数与协议误用抛出 TypeError。

## 诊断记录

诊断用 `RecordedFailure` 保存脱离资源图的有界数据，直接调用者仍收到原始异常。`RecordedFailure.capture(error)` 产出可序列化的 `ErrorSnapshot`：

- 自定义 Error 把要公开的文本放在 `[RecordedFailure.fields]` 数据属性中，捕获其中的字符串和字符串数组。
- 构造 `ConfigurationValidationError` 时，任何格式错误的[校验问题](../guide/writing-plugins.md#configuration)都会触发 `TypeError`。记录外部异常的 `issues` 时，快照只保留格式有效的项。
- 可以读取其他 Realm 的原生异常和抑制异常；重复出现或循环的异常只记录名称、消息、错误码与 `repeated: true`。读取属性时抛错的异常记为 `UnreadableError`。
- 一份捕获最多 256 个条目和 65,536 个 UTF-16 码元的文本，超出时根快照带 `truncated: true`。
- `error` 与 `suppressed` 总是同时存在或同时缺省。

Host 隔离后，每个失败在 `host.diagnostics.get().error?.errors` 中各占一条，按发生顺序追加，共用一份额度。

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
| `CONTRIBUTION_UNAVAILABLE` | 贡献未发布、已撤回、提供方已封闭，或选择期间来源再次发布。先检查 Host 状态，健康时可在收到发布通知后重新读取。 |
| `EVENT_BEFORE_COMMIT` | 候选 setup 尚未提交，不能向外广播事件。 |
| `GROUP_CONFLICT` | 分组 ID 或声明重复冲突。 |
| `GROUP_FOREIGN` | Group 句柄不属于该 Host。 |
| `GROUP_UNCOMMITTED` | 变更要移除、扩展或安装到的 Group 句柄在结果状态中未提交。 |
| `HOST_BUSY` | 正在转换或受影响代次仍有前台借用；等待工作完成，基线未变时可重用尚未消费的 Plan。 |
| `HOST_QUARANTINED` | 整个 Host 已终止可用性；检查诊断快照的 `error` 与 `host.instances`，按[隔离处置流程](../guide/transactions.md#quarantine) 处理。 |
| `INSTALLATION_CONFLICT` | 安装 ID 或声明重复冲突。 |
| `INSTALLATION_FOREIGN` | Installation 句柄不属于该 Host。 |
| `INSTALLATION_UNCOMMITTED` | 变更要更新或移除的 Installation 句柄未提交：它可能已被移除，也可能仍待定于另一个变更中。 |
| `LIFETIME_DISPOSED` | 所有者或视图已封闭，或读取了已归还的租约或已失效的共享条目的 `value`。参阅[隔离后的视图](../guide/transactions.md#quarantine)。 |
| `MANIFEST_INVALID` | 校验错误指出不符合协议的字段。读取发行声明时抛出的原始值保存在 `cause` 中。 |
| `MODULE_INVALID` | 模块没有提供有效的 Plugin 声明。 |
| `MODULE_LOAD_FAILED` | Loader 失败；检查 cause 和输入 Reference。 |
| `PERMISSION_DENIED` | 准入策略拒绝权限；检查 denied 与当前策略。 |
| `PLAN_CONSUMED` | Plan 已经使用过，必须生成新计划。 |
| `PLAN_FOREIGN` | Plan 没有由此 Host 签发。 |
| `PLAN_STALE` | 计划的基线版本已过期；重新规划。 |
| `PLATFORM_BUSY` | 最终激活转换或释放正在执行；待返回后再发起新的 Platform 变更。 |
| `PLATFORM_UNAVAILABLE` | Platform 或 Catalog 已不可用，或目标已失效：Host 已被隔离，或 Platform 的 Group 已被移除。 |
| `PROVIDES_INVALID` | 通过 `details.installation` 定位出错的安装。服务与声明不符时，错误消息先指出首个未声明的输出别名，没有多余别名时指出首个缺失的别名。返回值无法读取或结构不合法时，`cause` 保留捕获输出时的原始错误。若读取期间发生取消，getter 抛出的本次取消原因仍按取消处理，独立的输出错误仍会导致准备失败。 |
| `REGISTRATION_CYCLE` | 选择的发行依赖图包含循环。 |
| `REGISTRATION_DEPENDENCY_INACTIVE` | 已安装的 Registration 仍依赖正要移除的 Registration；保留依赖，或同时移除消费者。 |
| `REGISTRATION_DEPENDENCY_INCOMPATIBLE` | 依赖的所选版本不满足消费者 Manifest 的范围；消费者可以是本次激活的目标，也可以是已安装的 Registration。 |
| `REGISTRATION_DEPENDENCY_MISSING` | 激活需要的 Registration 不存在，或正被同一次激活移除。 |
| `REGISTRATION_FOREIGN` | Registration 句柄属于另一个 Platform。 |
| `REGISTRATION_UNAVAILABLE` | Registration 已不再被此 Platform 选择。 |
| `SELECTION_SUPERSEDED` | 等待期间用户选择已更新；旧结果不能覆盖它。 |
| `SERVICE_CONFLICT` | 同一装配域存在重复 Service 提供者。 |
| `SERVICE_CYCLE` | 服务绑定形成环。已有提供者的可选依赖也参与检查。`details.dependencyPath` 按提供者到消费者的方向给出一条闭合路径。请勿依赖特定的环或起点。 |
| `SERVICE_MISSING` | 缺少必需 Service 的提供者。 |
| `SERVICE_UNAVAILABLE` | 当前没有可借用的已提交 Service 代次。 |
| `SHUTDOWN_TIMEOUT` | 退出等待超时，底层义务仍可继续存在。 |
| `TRANSITION_FAILED` | 执行转换失败；通过 details.outcome 和 cause 判断恢复结果。 |
