# 响应式与观察

`@dougongjs/reactive` 零外部依赖，不依赖 Host。`signal` 返回一个冻结的二元组，包含只读的 `Signal` 和写入函数。状态所有者保留写入函数，直接将信号交给消费者。`computed` 创建惰性的 `Signal`，`batch` 合并通知。`get()` 读取，`subscribe(listener)` 不立即重放，返回标准 Disposable。显式释放时从本包导入 `disposeSymbol` 或 `asyncDisposeSymbol`，它们在缺少原生释放符号的环境中同样可用。

```ts
import { bridge, computed, observe, signal } from "@dougongjs/reactive";

const [query, setQuery] = signal("");
const local = bridge(lifetime, readableFromAnotherBundle);
const title = computed(() => `${query.get()}: ${local.get()}`);

observe(lifetime, title, (value, generation) => {
  generation.spawn((signal) => render(value, signal));
});
setQuery("dougong");
```

`batch`、`computed`、`subscribe` 与 `observe` 的回调必须同步完成。类型拒绝返回 Promise 或 thenable 的回调，运行时也会以 TypeError 拒绝并观察该异步结果。Promise 可以作为数据保存；异步工作通过所有者的 `spawn` 管理。

## 信号

写入后立即可读，在 `batch` 中也一样。可写信号的值变化时会通知订阅者。无人订阅的 `computed` 按需计算。有订阅时，它在投递前核对结果，只有值或抛出的错误按 `Object.is` 比较发生变化时才通知。失败和恢复各算一次变化。计算形成循环时读取抛错，输入解除循环后恢复。

每个订阅以加入时的结果为起点。假设一个批次内计算值从 0 变为 1 又回到 0，原有订阅不会收到通知，在 1 时加入的订阅会收到最终的 0。如果需要跟踪派生结果相同时的输入变化，请直接订阅输入信号。

## 桥接

`Readable<T>` 是 `get()` 加 `subscribe()` 的结构协议。来自另一个 bundle、版本副本或其他实现的源通过 `bridge(owner, source)` 进入本地依赖图，订阅由 `BridgeOwner` 的 `defer` 拥有，没有跨副本的全局状态。所有者退出时，bridge 取消外部订阅、清除保存的值，并给现有订阅一次终止通知；之后调用 `get` 或 `subscribe` 会抛错。源读取失败时本地读取抛出同一错误，下一次成功读取即恢复。

## 观察

`observe(owner, source, observer)` 为每个源值创建一个子所有者：先完整释放旧子树，再创建新子树；切换期间的多次变化合并为最新值。`ObservationOwner` 只需提供 `defer`、`child` 与 `spawn`，子所有者实现标准异步释放。`ObservationTask` 只描述完成，其 `result` 为 `PromiseLike<unknown>`。

`Observer` 同步登记资源，异步工作交给 `generation.spawn`。回调抛出的失败由观察任务的所有者报告，旧代次释放失败时不会启动新代次。显式写出 `Observer<T, Child>` 时结果默认为 `void`，需要其他同步返回类型时给出第三个类型参数。

返回的 `AsyncDisposable` 提前结束观察：撤销订阅、结束排空任务、释放当前子所有者，并等待所有者注销。重复关闭得到同一结果。本地释放与注销分别失败时，结果为 `AggregateError`，本地错误在前。调度器提前结束任务也会通过同一路径关闭观察。

观察与桥接在连接时捕获源和所有者的方法；要切换实现，先关闭原连接，再建立新连接。
