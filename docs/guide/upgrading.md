# 升级指南

把应用使用的 Dougong 包一起升级到同一个版本，再运行类型检查和测试。

## 从 0.30 升级

| 以前 | 现在 |
| --- | --- |
| 一次 `platform.select` 给出同一个名称的两个构建时，选择后一个 | 抛出 `TypeError` |

## 从 0.29 升级

| 以前 | 现在 |
| --- | --- |
| 用 `assertPlugin(value)` 检查之后安装 `value` | 安装 `capturePlugin(value)` 返回的声明 |
| `lifetime.track(work)` 总是返回 Promise | 和 `use` 一样，`work` 同步返回或抛出时，它也同步返回或抛出。Lifetime 已经关闭时直接抛出 `LIFETIME_DISPOSED` |
| 监听或 `use` 的回调一开始就关闭自己所在的子 Lifetime 时，可以 `await` 它的 `dispose()` | 子 Lifetime 总是等回调结束，回调不能再等它。改用 `lifetime.spawn(() => child.dispose())` |
| `authorize` 返回 `false`，插件仍然通过 | 类型不再允许返回值，要拒绝就抛出错误 |
| 类型 `Borrowed` | `CallbackResult` |

## 从更早的版本升级

先按 [0.29.0 的升级指南](https://github.com/Tangerg/dougong/blob/v0.29.0/docs/guide/upgrading.md)升级到 0.29。
