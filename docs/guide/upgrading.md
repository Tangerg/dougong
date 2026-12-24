# 升级指南

把应用使用的 Dougong 包一起升级到同一个版本，再运行类型检查和测试。

## 从 0.28 升级

| 以前 | 现在 |
| --- | --- |
| 手写 `Edit`，或者复制后改写它 | 调用 `install`、`replace`、`configure` 或 `remove`。其他对象以 `TypeError` 拒绝 |
| 配置中有共享内存，或者 `Blob`、`CryptoKey` 这样的平台对象 | 抛出 `DataCloneError`。把它们作为 Service 传递 |
| `requires`、`provides` 或 Manifest 的 `dependencies` 是数组、`Map` 或类的实例 | 使用普通对象，否则以 `PLUGIN_INVALID` 或 `MANIFEST_INVALID` 拒绝 |
| 插件停止后仍能在其他插件的 Lifetime 中登记监听和贡献，但没有作用 | 抛出 `LIFETIME_DISPOSED` |

## 从更早的版本升级

先按 [0.28.0 的升级指南](https://github.com/Tangerg/dougong/blob/v0.28.0/docs/guide/upgrading.md)升级到 0.28。
