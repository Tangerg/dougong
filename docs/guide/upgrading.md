# 升级指南

将应用使用的 Dougong 包一起升级到同一版本，再运行应用的类型检查和集成测试。

| 已发布版本 | 从上一版升级 |
| --- | --- |
| 0.16.0 | 首次安装改用 Host 变更，借用直接返回结果，外部插件统一通过 `activate` 激活或移除。[迁移步骤](./migrating-to-0.16.md) · [发布说明](../reference/release-0.16.0.md) |
| 0.15.0 | 将 Host 日志改为单一回调，并在贡献撤回时释放保留的租约。[发布说明与迁移](../reference/release-0.15.0.md) |

早期发布说明和迁移步骤可从归档索引逐项打开。[早期升级文档](https://github.com/Tangerg/dougong/blob/v0.15.0/docs/guide/upgrading.md) · [所有源码标签](https://github.com/Tangerg/dougong/tags)
