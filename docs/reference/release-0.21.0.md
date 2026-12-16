# Dougong 0.21.0

将应用使用的 Dougong 包一起升级到 0.21.0。本次升级需要修改契约导入和共享贡献行的读取方式。

## 从 0.20.1 升级

1. 从 `dougong/contracts` 导入 `service`、`extensionPoint`、`event`、`optional` 及[契约类型](./core-api.md#契约)。根入口保留执行与装配 API。纯契约模块可只使用 ES2022 类型。浏览器原生模块须更新 [import map](../guide/getting-started.md#浏览器原生-esm)。
2. 将共享贡献行的 `row.installation` 和 `row.key` 改为 `row.entry.installation` 和 `row.entry.key`。自定义贡献源须在无变更时返回同一快照，租约的 `entry` 必须指向实际借用的发布条目。普通 `view.get()` 仍直接返回条目。
3. 收到变更通知后重新取得共享行。旧行的 `value` 已失效，读取时会抛出 `LIFETIME_DISPOSED`。比较 `previous.entry === current.entry` 可以识别同一次发布。即使相同，后续也要读取新行。运行时按位置借用最新值或核对原发布，见[应用代码消费](../guide/application-code.md#如何识别发布)。
4. `dougong/advanced` 的 `freezeAbortReason()` 无参返回类型改为 `Readonly<Error>`。用 `isCancellationReason` 判断取消原因。

## 同步借用

同步读写 Service 可使用 `host.useSync(token, callback)`。调用与 `host.use` 共用服务准入和前台借用计数。回调可能返回 Promise 时请使用 `host.use`。两者都只在借用期间授予访问权。[Core API](./core-api.md)

[与 0.20.1 的完整差异](https://github.com/Tangerg/dougong/compare/v0.20.1...v0.21.0) · [English release notes](../en/reference/release-0.21.0.md)
