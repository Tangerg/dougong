# 升级指南

将应用使用的 Dougong 包一起升级到同一版本，再运行应用的类型检查和集成测试。

## 尚未发布

将 `computed` 内创建的订阅、`bridge` 和 `observe` 移到计算外，由明确的所有者管理。计算期间创建这些资源会抛出 `TypeError`。

`batch` 和订阅回调中的写入在当前批次或投递轮结束后生效。若要在回调中使用新值，请先用局部变量计算，再调用写入函数。提交前加入的订阅能看到最终变化。需要逐次记录时使用事件。

用 `const [count, setCount] = signal(0)` 创建信号，把 `count.set(1)` 改为 `setCount(1)`。源信号、派生信号和桥接信号统一使用只读的 `Signal<T>`，删除 `ReadonlySignal<T>` 导入。只读暴露时直接传递 `count`，可以删掉只为隐藏写入方法而添加的 `computed(() => count.get())`。

Platform 切回之前的 Artifact 时，如果需要重新安装或更新，会再次请求 `load` 授权并调用加载器。加载器应允许多次加载同一修订。

插件和契约包需要一起重新构建。可选依赖的标识从 `requirement.service.id` 改为 `requirement.id`。声明时仍用 `optional(TOKEN)`。

`computed.subscribe` 现在会在投递时核对派生结果。若需要跟踪结果相同时的输入变化，请改为订阅输入。详见[信号](./reactive.md#信号)。

## 已发布版本

| 已发布版本 | 从上一版升级 |
| --- | --- |
| 0.21.0 | 契约入口独立，服务支持同步借用，共享贡献行改为 `entry` 与 `value`。[发布说明与迁移](../reference/release-0.21.0.md) |
| 0.20.0 | 配置按变更顺序验证，贡献和观察在异常路径上也会释放资源，Platform 复用成员列表。[发布说明与迁移](../reference/release-0.20.0.md) |

早期发布说明和迁移步骤可从归档索引逐项打开。[早期升级文档](https://github.com/Tangerg/dougong/blob/v0.19.0/docs/guide/upgrading.md) · [所有源码标签](https://github.com/Tangerg/dougong/tags)
