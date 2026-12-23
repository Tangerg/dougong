# 响应式状态

`@dougongjs/reactive` 提供信号、计算值和批量更新，没有外部依赖，也不依赖 Host。`signal` 返回一个冻结的二元组，包含只读的 `Signal` 和写入函数。状态所有者保留写入函数，直接将信号交给消费者。`computed` 创建惰性的 `Signal`，`batch` 合并写入。`get()` 读取，`subscribe(listener)` 不立即重放，返回标准 Disposable。

```ts
import { batch, computed, signal } from "@dougongjs/reactive";

const [origin, setOrigin] = signal("https://api.example");
const [account, setAccount] = signal("alice");
const endpoint = computed(() => `${origin.get()}/events/${account.get()}`);
const subscription = endpoint.subscribe(() => console.log(endpoint.get()));
batch(() => {
  setOrigin("https://edge.example");
  setAccount("bob");
}); // https://edge.example/events/bob
subscription[Symbol.dispose]();
```

连接、任务等资源需要跟随一个值重建时，把信号交给 Core 的 [`observe`](./lifetime.md#observe)。

`batch`、`computed` 与 `subscribe` 的回调必须同步完成。类型拒绝返回 Promise 或 thenable 的回调，运行时也会以 TypeError 拒绝并观察该异步结果。Promise 可以作为数据保存。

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

`computed` 可以重算，也可能从未执行。计算函数只负责读值与推导。它在执行期间写信号、订阅，或建立、更新、释放桥接都会抛出 `TypeError`。请在计算外建立订阅并将其交给所有者，或用 [`observe`](./lifetime.md#observe) 管理每个值对应的资源。

无人订阅的 `computed` 按需计算。每一轮先提交所有源写入，算完有订阅的依赖图，再依次投递源通知和派生通知。每个计算节点只在值或抛出的错误按 `Object.is` 比较发生变化时，才通知直接依赖它的计算和订阅者。失败和恢复各算一次变化。计算形成循环时读取抛错，输入解除循环后恢复。需要逐个记录动作时，使用事件。

## 桥接

`Readable<T>` 是 `get()` 加 `subscribe()` 的结构协议。`bridge(source)` 把来自另一个 bundle、版本副本或其他实现的源接入本地依赖图，没有跨副本的全局状态。它返回一个带标准释放方法的 `Signal`，由调用方负责释放：

```ts
import { bridge, computed } from "@dougongjs/reactive";

const remote = context.lifetime.use(bridge(readableFromAnotherBundle));
const title = computed(() => `${query.get()}: ${remote.get()}`);
```

桥接先订阅，再读取初值。后续值遵循本地信号的提交规则。源读取失败时本地读取抛出同一错误，下一次成功读取即恢复。源在 `get()` 中同步发出更新时，桥接丢弃这次已过期的值或错误，在当前读取返回后再读最新值。源必须能完成一次不触发新更新的读取。

释放会立即撤销读取权限、取消外部订阅并丢弃待提交的值，即使此时仍在批次中。现有订阅收到一次终止通知，之后调用 `get` 或 `subscribe` 会抛错。

桥接在建立时捕获源的方法。要切换实现，先释放原桥接，再建立新桥接。源的 `subscribe` 必须立即返回同步的 `Disposable`。首次读取失败时抛出原错误。若取消外部订阅也失败，则抛出依次包含两者的 `AggregateError`。
