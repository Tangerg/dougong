# Dougong 0.24.1

将应用使用的 Dougong 包一起升级到 0.24.1。从 0.24.0 升级无需修改应用代码，运行环境要求保持不变。

## 释放被拒后立即提交工作

如果 Service 正被借用，Core 会以 `HOST_BUSY` 拒绝移除。现在，[Platform](./platform.md) 恢复 `active` 时已结束本次释放。诊断订阅者可以在新会话的首次通知中调用 `platform.activate(target)`。旧会话信号仍保持取消。要重新释放，请先等待借用结束。

## 事件激活

按同一事件名反复预览和激活时，Platform 会复用按注册顺序排列的匹配结果。新增、改选或移除 Registration 会使相关结果失效。既没有选中项也没有移除项时，激活仍检查依赖图，诊断订阅者无需重读快照。

[与 0.24.0 的完整差异](https://github.com/Tangerg/dougong/compare/v0.24.0...v0.24.1) · [English release notes](../en/reference/release-0.24.1.md)
