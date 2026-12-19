# 响应式与观察

`@dougongjs/reactive` 零外部依赖，不依赖 Host。`signal` 返回一个冻结的二元组，包含只读的 `Signal` 和写入函数。状态所有者保留写入函数，直接将信号交给消费者。`computed` 创建惰性的 `Signal`，`batch` 合并写入。`get()` 读取，`subscribe(listener)` 不立即重放，返回标准 Disposable。用 `subscription[Symbol.dispose]()` 取消订阅，用 `await observation[Symbol.asyncDispose]()` 关闭观察。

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

在批次和订阅回调之外，写入函数会先提交新值，再同步投递通知。`batch` 内的 `get()` 只读上一次提交的值。嵌套批次共享一个提交点。外层回调退出时，每个源只提交最后一次写入，按各源首次写入的顺序处理。最终值与原值按 `Object.is` 相等时，连依赖都不会失效。提交前加入的订阅会收到这次变化。

```ts
const [count, setCount] = signal(0);
batch(() => {
  setCount(1);
  setCount(2);
  console.log(count.get()); // 0
});
console.log(count.get()); // 2
```

同一轮订阅者看到同一组已提交的信号值。回调里的写入等本轮结束后一起提交。若第一个订阅者在看到 1 时写入 2，两个订阅者都会先看到 1，再看到 2。反馈写入必须能收敛。批次回调抛错时仍提交已经发出的写入。订阅者抛错时会继续投递，最后同步抛出异常或按发生顺序合并的 `AggregateError`。

`computed` 可以重算，也可能从未执行。计算函数只负责读值与推导。它在执行期间写信号、订阅、建立或更新桥接、撤销桥接或启动 `observe` 都会抛出 `TypeError`。请在计算外建立订阅并将其交给所有者，或用 `observe` 管理每个值对应的资源。

无人订阅的 `computed` 按需计算。每一轮先提交所有源写入，算完有订阅的依赖图，再依次投递源通知和派生通知。每个计算节点只在值或抛出的错误按 `Object.is` 比较发生变化时，才通知直接依赖它的计算和订阅者。失败和恢复各算一次变化。计算形成循环时读取抛错，输入解除循环后恢复。需要逐个记录动作时，使用事件。

## 桥接

外部 `Readable` 在 `get()` 中同步发出更新时，`bridge` 和 `observe` 会丢弃这次已过期的值或错误，在当前读取返回后再读最新值。数据源必须能完成一次不触发新更新的读取。读取到稳定结果后，`observe` 才决定是否释放当前资源。

桥接先订阅，再读取初值。后续值遵循本地信号的提交规则。所有者退出时立即撤销读取权限并丢弃待提交的值，即使此时仍在批次中。

`Readable<T>` 是 `get()` 加 `subscribe()` 的结构协议。来自另一个 bundle、版本副本或其他实现的源通过 `bridge(owner, source)` 进入本地依赖图，订阅由 `BridgeOwner` 的 `defer` 拥有，没有跨副本的全局状态。所有者退出时，bridge 取消外部订阅、清除保存的值，并给现有订阅一次终止通知；之后调用 `get` 或 `subscribe` 会抛错。源读取失败时本地读取抛出同一错误，下一次成功读取即恢复。

## 观察

`observe(owner, source, observer)` 为每个源值创建一个子所有者：先完整释放旧子树，再创建新子树；切换期间的多次变化合并为最新值。`ObservationOwner` 只需提供 `defer`、`child` 与 `spawn`，子所有者实现标准异步释放。`ObservationTask` 只描述完成，其 `result` 为 `PromiseLike<unknown>`。任务收到结构化的 `CancellationSignal`，自定义所有者可以独立实现这个协议，无需 DOM 或 Core 依赖。

`Observer` 同步登记资源，异步工作交给 `generation.spawn`。回调抛出的失败由观察任务的所有者报告，旧代次释放失败时不会启动新代次。显式写出 `Observer<T, Child>` 时结果默认为 `void`，需要其他同步返回类型时给出第三个类型参数。

返回的 `AsyncDisposable` 提前结束观察：撤销订阅、结束排空任务、释放当前子所有者，并等待所有者注销。重复关闭得到同一结果。本地释放与注销分别失败时，结果为 `AggregateError`，本地错误在前。调度器提前结束任务也会通过同一路径关闭观察。

观察与桥接在连接时捕获源和所有者的方法。要切换实现，先关闭原连接，再建立新连接。自定义信号的 `onAbort` 必须返回同步的 `Disposable`。任务在登记时捕获释放方法，注销失败会和读取或清理失败一并报告。

即使释放操作是异步的，登记方法也必须立即返回句柄。用 Promise 代替句柄会导致登记立即失败。若句柄稍后到达，框架会释放它一次。此次释放若失败，运行时会收到一个独立的拒绝。

`bridge` 和 `observe` 同步建立连接。建立失败时，若回滚成功，调用方会收到原始错误。若本地清理或所有者注销也同步抛错，调用方会收到 `AggregateError`，其中依次列出建立连接、本地清理和注销的错误。自定义所有者需要等待 `defer` 登记的清理回调完成，并报告后来发生的异步失败。主动关闭观察时，所有者转交的同一次清理失败只计一次。若所有者未调用清理回调就自行失败，即使抛出同一对象，也保留两项失败。
