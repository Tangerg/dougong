# Dougong 0.14.0

`dougong`、`@dougongjs/platform` 和 `@dougongjs/reactive` 同步发布为 0.14.0。使用 0.13.0 的应用升级时需要检查高级原语、错误处理与自定义 Host 适配器。[逐项迁移指南](../guide/migrating-to-0.14.md)

- **贡献租约。** `view.retain(id)` 可让同步渲染在多次读取间持有贡献。收到变化通知或变更 Host 前，应先释放租约。
- **受管任务。** `lifetime.run(task, signal?)` 可同时接受所有者和调用方的取消，关闭时等待任务完成，返回的 Promise 将失败交给调用方。
- **可独立传递的操作。** 插件的 `context.events`、`context.contributions` 和 Platform 操作支持作为回调传递。
- **适配器与错误处理。** `dougong/advanced` 的普通记录捕获原语改名为 `capturePlainRecord`，并导出 `isTrimmedText`。错误码区分未提交的安装或分组、已消费的 ChangeSet、其他 Platform 的 Registration 和已经失去的交付目标。自定义 Host 适配器须提供 `group`。

[与 0.13.0 的完整差异](https://github.com/Tangerg/dougong/compare/v0.13.0...v0.14.0) · [English release notes](../en/reference/release-0.14.0.md)
