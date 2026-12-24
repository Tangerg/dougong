# 升级指南

把应用使用的 Dougong 包一起升级到同一个版本，再运行类型检查和测试。

## 从 0.27 升级

| 以前 | 现在 |
| --- | --- |
| 读取 `Edit` 中的 `configuration` | 调用它的 `copyConfiguration()`，每次得到一份新的副本 |

## 从更早的版本升级

先按 [0.27.0 的升级指南](https://github.com/Tangerg/dougong/blob/v0.27.0/docs/guide/upgrading.md)升级到 0.27。
