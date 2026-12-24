# 升级指南

把应用使用的 Dougong 包一起升级到同一个版本，再运行类型检查和测试。

## 从 0.25 升级

| 以前 | 现在 |
| --- | --- |
| 监听者写入 signal 后立即生效 | 这一轮的监听者都运行之后才生效，见[在监听者中写入](./reactive.md#writing) |
| `use` 的回调返回 Promise 以外的可等待对象时，原样返回 | 返回它的 Promise，借用持续到它结束 |
| 声明和清单在安装之后仍随传入的对象变化 | 在 `install`、`replace` 和 `select` 时记下 |
| 预发布版本不满足一般的版本范围，包括 `*` | 范围也包含其中的预发布版本，见 [Artifact](./platform.md#artifact) |
| `ArtifactOrigin` 的 `platform` | 删除。Installation 的 id 以 Platform 的 `id` 开头 |

## 从更早的版本升级

先按 [0.25.0 的升级指南](https://github.com/Tangerg/dougong/blob/v0.25.0/docs/guide/upgrading.md)升级到 0.25。
