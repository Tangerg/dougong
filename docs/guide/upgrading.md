# 升级指南

把应用使用的 Dougong 包一起升级到同一个版本，再运行类型检查和测试。

## 从 0.28 升级

| 以前 | 现在 |
| --- | --- |
| 手写 `Edit`，或者复制后改写它 | 调用 `install`、`replace`、`configure` 或 `remove`。其他对象以 `TypeError` 拒绝 |

## 从更早的版本升级

先按 [0.28.0 的升级指南](https://github.com/Tangerg/dougong/blob/v0.28.0/docs/guide/upgrading.md)升级到 0.28。
