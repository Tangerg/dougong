# 错误码

```ts
try {
  await host.apply(plan);
} catch (error) {
  if (!(error instanceof DougongError) || error.code !== "HOST_BUSY") throw error;
  showMessage("稍后再试");
}
```

取消以 `signal.reason` 拒绝，不使用错误码。插件和回调自己抛出的错误不会被替换，只在命令失败时作为 `cause`。

用错 API 时抛出 `TypeError`，配置不能复制时抛出 `DataCloneError`。它们也没有错误码。

## 规划

| 错误码 | 何时出现 |
| --- | --- |
| `PLUGIN_INVALID` | 声明缺少名称或 `setup`，或者其中的 Contract、schema 不正确 |
| `INSTALLATION_CONFLICT` | 安装的 id 已经存在 |
| `INSTALLATION_MISSING` | 编辑的 id 没有安装 |
| `SERVICE_MISSING` | 没有插件提供需要的 Service |
| `SERVICE_CONFLICT` | 两个插件提供同一个 Service |
| `SERVICE_CYCLE` | 插件互相依赖。`details.installations` 是依赖的路径 |
| `CONFIGURATION_INVALID` | 配置没有通过 schema。`details.issues` 列出全部问题 |

## 执行

| 错误码 | 何时出现 |
| --- | --- |
| `PLAN_STALE` | 规划之后有了新的提交，或者 Plan 来自其他 Host。需要重新规划 |
| `HOST_BUSY` | 另一个命令正在执行，或者要停止的插件正在被借用 |
| `PROVIDES_INVALID` | `setup` 没有返回声明提供的 Service |
| `TRANSITION_FAILED` | 有插件启动失败，Host 已经[恢复原状](../guide/transactions.md#execution) |
| `HOST_QUARANTINED` | 有资源没能释放，或者无法恢复原状。Host [不再接受命令](../guide/transactions.md#quarantine) |

## 使用

| 错误码 | 何时出现 |
| --- | --- |
| `SERVICE_UNAVAILABLE` | `host.use` 借用的 Service 现在没有正在运行的提供者 |
| `CONTRIBUTION_UNAVAILABLE` | `use` 的条目已经移除，或者它的插件没有在运行 |
| `INSTANCE_NOT_RUNNING` | 插件在启动成功之前或停止之后发出事件 |
| `LIFETIME_DISPOSED` | 向已经结束的 Lifetime 登记资源、工作、监听或贡献 |

## Platform

| 错误码 | 何时出现 |
| --- | --- |
| `MANIFEST_INVALID` | Manifest 的字段不正确。消息列出全部问题 |
| `API_INCOMPATIBLE` | 插件不适用于应用的 API 版本 |
| `ARTIFACT_NOT_SELECTED` | 要求安装的插件没有选择构建 |
| `DEPENDENCY_UNSATISFIED` | 交付之后有插件缺少依赖，或者依赖的版本不合适 |
| `ARTIFACT_UNAVAILABLE` | 授权或加载失败。`details.failures` 列出每个插件的原因 |
| `PERMISSION_DENIED` | `allowPermissions` 没有授予插件需要的权限 |
