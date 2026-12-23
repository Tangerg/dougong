# 生命周期与资源

Lifetime 是结构化的资源树。每个 Instance 拥有一个根，插件通过 `context.lifetime` 登记工作与资源，通过 `child(label)` 创建可以提前释放的子树。只有 Engine 能停止整个 Instance。

| 能力 | 承诺 |
| --- | --- |
| `use(resource)` | 接管带标准释放方法的资源，返回原资源 |
| `defer(cleanup)` | 登记最终释放函数，返回可提前释放的句柄 |
| `child(label)` | 创建由父树拥有的 `ChildLifetime`；`child[Symbol.asyncDispose]()` 提前关闭它 |
| `spawn(task)` | 启动可取消的后台任务；`result` 以任务结果完成，失败同时交给 Host 报告器 |
| `run(task, signal?)` | 为调用方运行受管工作；退出或 `signal` 都会取消它，失败只通过返回的 Promise 拒绝 |
| `track(start)` | 同步调用 `start(signal)` 并原样返回其 Promise，退出时取消并等待它 |
| `acquire(factory)` | 先登记义务再创建资源；返回的 Promise 以被接管的资源完成 |
| `interrupt(callback)` | 登记排空工作之前执行的中断，例如关闭阻塞读取 |
| `signal` | 合作式取消信号 |

```ts
const connection = await lifetime.acquire(async (signal) => openConnection(signal));
lifetime.interrupt(() => connection.interruptRead());
lifetime.spawn((signal) => connection.readUntilClosed(signal));
```

`acquire` 的类型参数是工厂的返回类型，`Awaited<Result>` 必须满足 `Resource`。通常交给 TypeScript 推断；显式标注异步工厂时写 `acquire<Promise<Connection>>`。

## 所有权

一个外部资源对象同一时刻只有一个 Lifetime 所有者；释放成功之前，其他 Lifetime 不能接管它。共享资源交给一个明确的 Lifetime，再通过 Service 参数传递使用权。

`defer`、`interrupt`、Task、子 Lifetime、观察、事件监听和贡献返回的句柄只控制原登记。`use` 与 `acquire` 拒绝接管这些控制句柄；直接调用句柄的标准释放方法即可提前结束。

`Symbol.dispose` 必须同步完成，异步释放使用 `Symbol.asyncDispose`。同步释放返回 Promise 或 thenable 时以 TypeError 拒绝，资源仍归原 Lifetime。

## 退出顺序

退出依次封闭入口、撤回发布、传播取消、执行全部中断、等待进行中的工作与获取，最后逆序释放资源。用 `interrupt` 解除阻塞，用 `defer` 执行任务结束后才能进行的销毁。

封闭与取消是两个阶段。Engine 先封闭受影响的代次，再按依赖顺序等待消费者退出，因此提供者可能已经 `sealed` 而信号尚未取消：此时新的 `acquire` 被拒绝，已登记的获取仍可交付资源，让消费者完成最后的 flush。

前台借用（`host.use`、`host.useSync`、贡献 `use` 与租约）让所有者保持忙碌。影响它的 Host 变更以 `HOST_BUSY` 拒绝。显式关闭子 Lifetime 会先撤回贡献并发出取消信号，再等借用归还后清理资源。持有租约时如果等待同一子树关闭，双方可能互相等待。

租约保留取得时的引用。贡献更新后，新借用可以读到新值，旧租约仍指向原值。闭包、可变对象和外部资源仍能变化。归还后，框架可以撤销句柄的读取权限，已经取出的 JavaScript 引用仍由应用负责停止使用。

事件、贡献与日志方法由创建它们的 Lifetime 撤销，不计入快照的 `cleanups`。清理回调即使在等待超时后仍可写日志。实际清理结束时，Lifetime 先撤销这些方法，再通知观察者退出结果。此时调用保留的日志方法会抛出 `LIFETIME_DISPOSED`。

## 失败与超时

清理失败不会被当作干净退出。失败的子树不能释放父资源，未退出消费者的提供者也被保留；独立分支继续清理。任何释放失败，包括通过 child 或 defer 句柄提前释放的失败，都会使整个 Host 进入[隔离](./transactions.md#quarantine)：直接调用者收到原失败，隔离结果由正在执行的命令返回，没有命令时交给 `onError`。失败的清理不会重试。

Host 先隔离所有服务，再读取应用异常的属性，未结义务与 Host 的错误记录共用这次读取。两个资源抛出同一个错误对象时，两项失败都会保留。提前释放的句柄再次被调用时仍返回原错误。

`shutdownDeadline` 只结束等待，不证明工作已经停止；`CancellationSignal` 不能强制终止 JavaScript，硬终止需要 Worker 或进程隔离。超时后 Engine 继续推进同一次退出：借用排空或消费者真正退出后，仍会执行此前暂缓的释放。迟到的完成或失败更新诊断并上报，但不恢复可用性，也不推进 `stateRevision`。

截止时间属于一次等待：Engine 等待一个 Instance 退出，或应用显式关闭一个子 Lifetime。随父级一起退出的子级共用父级的截止时间，所以一处挂起只产生一个 `SHUTDOWN_TIMEOUT`。到期即隔离 Host。

`LifetimeSnapshot.unresolved` 按失败的先后列出未完成的义务。`kind` 是登记的种类，`id` 是它在该 Lifetime 中的登记编号。`shutdown` 表示一次等待已经到期，或计时任务没能启动，实际退出结束时清除。若计时任务释放失败，记录会保留，父级资源也会保留。

## 随值重建资源 {#observe}

`observe(lifetime, source, observer)` 让资源跟随一个会变化的值。每个值拥有一个子 Lifetime，它的资源全部释放后，才为下一个值建立资源。

```ts
import { observe } from "dougong";

observe(context.lifetime, endpoint, (url, lifetime) => {
  const connection = lifetime.use(connect(url));
  lifetime.spawn((signal) => connection.readUntilClosed(signal));
});
```

`source` 是任何提供 `get()` 和 `subscribe()` 的 `Readable`，例如[信号](./reactive.md)、贡献视图或 `host.diagnostics`。

- 首次读取和回调同步执行。失败时释放已登记的资源，并将原错误抛给调用方。
- 切换期间的多次变化合并为最新值。新值与当前值按 `Object.is` 相等时保留现有资源。
- 之后的读取或回调失败会结束这次观察，并报告一次。释放失败时按[失败与超时](#失败与超时)处理，不再为新值建立资源。
- 插件已封闭、消费者仍在退出时，当前资源保持可用，不再跟随变化。
- 回调必须同步完成，异步工作交给它收到的子 Lifetime。释放返回的句柄可以提前结束观察。
- 读取、回调和切换引起的变化必须收敛。例如，每次切换都会改变 `host.instances`，插件不能观察自己所在 Host 的这个视图。

## 取消原因 {#cancellation}

外部操作已完成、等待它的代码尚未继续执行时，所属任务仍可能被取消。若结果只对活动任务有效，在最后一次 `await` 后、写入或发布前调用 `signal.throwIfAborted()`。`dougong/advanced` 的 `waitForResult` 可以提前结束等待。底层操作若可能迟到并产生资源，应用仍须负责回收。

每次独立退出创建自己的取消原因。在第一个取消回调执行前，整棵退出子树中仍在运行的 Lifetime 和关联任务都已收到同一原因。已独立取消的任务保留原原因。判断一项操作是否被取消时，使用 `spawn`、`run`、`track` 或 `acquire` 传给回调的信号。`lifetime.signal` 始终是同一个对象，退出后保持已取消。

`isCancellationReason(signal, error)` 只在信号已取消，且错误就是 `signal.reason`，或是 `cause` 数据属性为该原因的 `AbortError` 时成立。只有名称为 `AbortError` 不足以证明因果，自定义适配器应保留真正的取消原因。

## 诊断

`host.instances.get()` 列出 Host 仍拥有的每个 Instance，包括准备中和正在退出的代次。每行的 `lifetime` 是资源事实的只读投影，包含任务数、中断数、借用数与未完成义务。`installation` 与 `generation` 对应 `host.diagnostics.get().installations` 中已提交的行，该行只有在 Host 运行时才带 `generation`。

## 不可取消的外部操作

示例的 [`acquireForLifetime`](https://github.com/Tangerg/dougong/blob/main/examples/src/retired-acquisition.ts) 用 `spawn`、`defer` 和 `CancellationSignal` 分离等待与回收。先检查释放回调可调用，再由长寿命的操作所有者登记回收义务，最后才启动资源获取。代次接受资源后由代次释放，代次提前退出时由操作所有者回收迟到的资源。回收失败是未完成的清理义务，Host 不能报告已正常停止。

## 原生 I/O {#native-io}

在应用边界创建原生控制器，传递同一取消原因。读取响应体期间保留订阅，成功、失败或取消都在 `finally` 中解除订阅。

```ts
import type { CancellationSignal } from "dougong";

async function readText(url: string, signal: CancellationSignal) {
  signal.throwIfAborted();
  const request = new AbortController();
  const link = signal.onAbort((reason) => request.abort(reason));
  try {
    const response = await fetch(url, { signal: request.signal });
    if (!response.ok) throw new Error(response.statusText);
    return await response.text();
  } finally {
    link[Symbol.dispose]();
  }
}
```
