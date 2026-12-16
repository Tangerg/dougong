# 升级指南

将应用使用的 Dougong 包一起升级到同一版本，再运行应用的类型检查和集成测试。

## 0.22.0 之后（尚未发布）

同一轮先投递所有源通知，再投递派生通知。源订阅者仍可撤销尚未投递的回调，此时有订阅的计算已经完成。需要一起使用多个值时，用一个 [computed 信号](./reactive.md) 读取它们，把副作用放在订阅回调中。

## 已发布版本

| 已发布版本 | 从上一版升级 |
| --- | --- |
| 0.22.0 | 读写分离的信号、显式取消和应用调度的期限。[发布说明与迁移](../reference/release-0.22.0.md) |
| 0.21.0 | 契约入口独立，服务支持同步借用，共享贡献行改为 `entry` 与 `value`。[发布说明与迁移](../reference/release-0.21.0.md) |

早期发布说明和迁移步骤可从归档索引逐项打开。[早期升级文档](https://github.com/Tangerg/dougong/blob/v0.21.0/docs/guide/upgrading.md) · [所有源码标签](https://github.com/Tangerg/dougong/tags)
