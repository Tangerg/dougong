# 升级指南

把应用使用的 Dougong 包一起升级到同一个版本，再运行类型检查和测试。

## 从 0.26 升级

| 以前 | 现在 |
| --- | --- |
| `origin` 可以是任何能用 `structuredClone` 复制的值 | 只能是[基本值、数组和普通对象](./transactions.md)。它的类型要用 `type` 声明，TypeScript 不允许把 `interface` 当作 `PlainData` |
| 审批交付时，在 `platform.diagnostics` 中查找将要安装的构建 | 读取变更的 `origin`，见[按影响审批](./platform.md#approval) |
| `bridge` 的来源在计算时读取 | 在来源通知变化时读取 |

## 从更早的版本升级

先按 [0.26.0 的升级指南](https://github.com/Tangerg/dougong/blob/v0.26.0/docs/guide/upgrading.md)升级到 0.26。
