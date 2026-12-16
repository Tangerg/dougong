# Dougong 0.22.0

将应用使用的 `dougong`、`@dougongjs/reactive` 和 `@dougongjs/platform` 一起升级到 0.22.0，重新构建契约包和插件。五个公开入口都能在纯 ES 环境中运行。执行入口的 TypeScript 配置使用 `lib: ["ES2024", "ESNext.Disposable"]` 和 `types: []`。只声明契约的模块仍可使用 ES2022。

## 从 0.21.0 迁移信号

```ts
import { batch, signal } from "@dougongjs/reactive";

const [count, setCount] = signal(0);
batch(() => {
  setCount(1);
  setCount(2);
});
count.get(); // 2
```

- 把 `count.set(1)` 改成 `setCount(1)`。源信号、派生信号和桥接信号都暴露只读的 `Signal<T>`。删除 `ReadonlySignal<T>` 导入，只需读取时直接传递 `count`。
- `batch` 和订阅回调里的写入在批次或当前投递轮结束时生效。回调内需要新值时，先在局部变量中计算。提交前加入的订阅能看到最终变化。需要逐次记录时使用事件。
- `computed.subscribe` 仅在派生结果变化时通知。需要跟踪每个输入变化时，请订阅输入。将订阅、`bridge` 和 `observe` 移出 `computed`，交给明确的所有者管理。在计算期间创建这些资源会抛出 `TypeError`。[响应式状态与观察](../guide/reactive.md)

## 取消、期限和错误

1. 用 `createCancellation()` 创建取消源，向 Host 和 Platform 传递 `source.signal`。将任务参数从原生 `AbortSignal` 改为 `dougong` 的 `CancellationSignal`。把 `dougong/advanced` 的 `onAbort(signal, listener)` 改为 `signal.onAbort(listener)`，释放返回的 `Disposable` 即可退订。
2. 使用同一份 Core 创建的信号进行组合。首次取消的原因会在监听器执行前传遍关联信号。调用 `fetch` 等原生接口时，由应用转发取消并释放订阅。[原生 I/O 示例](../guide/lifetime.md#native-io)
3. 将 `shutdownTimeoutMilliseconds` 和 `restorationTimeoutMilliseconds` 替换为 `shutdownDeadline` 和 `restorationDeadline` 调度函数。省略时不设期限。超时后仍会追踪实际清理进度。[调度示例](../guide/transactions.md#execution)
4. 需要插件日志时提供同步 `log`。建议配置 `onError` 接收后台失败。未被接收的错误或最终报告失败会产生未处理的 Promise 拒绝，可能导致进程退出。[错误与取消](./core-api.md#errors)

## 契约和交付

- 可选依赖仍用 `optional(TOKEN)` 声明，读取标识时将 `requirement.service.id` 改为 `requirement.id`。
- Platform 切回旧 Artifact 并需要安装或更新时，会重新请求 `load` 授权并调用加载器。加载器应允许多次加载同一修订。
- Manifest 校验失败时按 `MANIFEST_INVALID` 处理。字段校验错误的 `cause` 为 `TypeError`，读取字段时抛出的原始异常仍会保留。[Platform API](./platform.md)

[与 0.21.0 的完整差异](https://github.com/Tangerg/dougong/compare/v0.21.0...v0.22.0) · [English release notes](../en/reference/release-0.22.0.md)
