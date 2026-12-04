# 从 0.13 迁移到 0.14.0

将使用中的 `dougong`、`@dougongjs/platform` 和 `@dougongjs/reactive` 一起升级到 0.14.0，再执行应用的类型检查和集成测试。[Release Notes](../reference/release-0.14.0.md) 列出完整发布范围。插件声明、Host 命令和 Lifetime 登记都无需修改。

## 改用新的记录捕获原语名

`dougong/advanced` 中捕获纯记录的原语改名为 `capturePlainRecord`。类型检查会报告旧的导入；参数、选项和结果不变。

```ts
import { capturePlainRecord, recordFields } from "dougong/advanced";

const fields = recordFields<AdapterOptions>()("name", "timeout");
const options = capturePlainRecord(input, "Adapter options", { fields });
```

如果适配器自己实现了“非空且无首尾空白”的标识检查，改用 `dougong/advanced` 的 `isTrimmedText`，与 Core 和 Platform 使用同一条规则。

## 更新错误码处理

按 `DougongError.code` 或 `PlatformError.code` 分支的代码需要更新以下情况。Core 错误码的类型是 `string`，类型检查发现不了过时的比较，请搜索代码确认。

| 情况 | 0.13 行为 | 0.14 错误码 |
| --- | --- | --- |
| 变更更新或移除未提交的 Installation：已被移除，或仍在另一个变更中待定 | 表示 Installation 已移除的错误码 | `INSTALLATION_UNCOMMITTED` |
| 变更移除、扩展或安装到结果状态中未提交的 Group | 表示 Group 已移除的错误码，或 `GROUP_MISSING` | `GROUP_UNCOMMITTED` |
| ChangeSet 计划后再次暂存或计划 | `TypeError` 或 `CHANGE_FOREIGN` | `CHANGE_CONSUMED`；请暂存新的 ChangeSet |
| Registration 句柄属于另一个 Platform | `TypeError` | `REGISTRATION_FOREIGN` |
| 加载等待期间 Platform Group 被移除 | `REGISTRATION_UNAVAILABLE` | `PLATFORM_UNAVAILABLE`；应退役该 Platform，不要重试 |

`CHANGE_FOREIGN` 表示 ChangeSet 来自另一个 Host。完整列表见[错误码](https://github.com/Tangerg/dougong/blob/v0.14.0/docs/reference/errors.md)。

## 检查 Platform 的 Host 替身

`PlatformOptions.host` 必须提供 `group`；Platform 不再从 Host 读取 `installation`。真实的 `Host` 已经满足要求，只需更新只实现了旧方法集合的测试替身。

## 可选采用

原先保持 `use` 回调不结束、以便跨同步渲染持有贡献值的读取方，可以改用 `view.retain(id)`。返回的 `ContributionLease` 提供 `value`；在 `subscribe` 报告新快照时，以及停止或变更 Host 之前，必须释放它：

```ts
const lease = view.retain(id);
render(lease.value);
// 收到下一次快照后，或停止、变更 Host 之前：
lease[Symbol.dispose]();
```

由调用方承担失败的受管工作可以使用 `lifetime.run(task, signal?)`，不必再手动组合 `AbortSignal.any([callerSignal, lifetime.signal])`。调用方信号只取消这一项工作；关闭仍会取消并等待它。

```ts
const { value } = await lifetime.run((signal) => fetchRows(query, signal), callerSignal);
```

`context.events`、`context.contributions` 和 Platform 的全部操作现在都可以解构或传给其他函数。参见[生命周期与资源](https://github.com/Tangerg/dougong/blob/v0.14.0/docs/guide/lifetime.md)和 [Core API](https://github.com/Tangerg/dougong/blob/v0.14.0/docs/reference/core-api.md)。
