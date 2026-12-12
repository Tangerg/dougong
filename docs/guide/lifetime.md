# 生命周期与资源

Lifetime 以组合构成资源树。根由 Instance 创建，插件通过 `child(label)` 创建子所有者。插件通过根视图 `context.lifetime` 登记资源和任务；只有 Engine 能停止 Instance。插件不能通过该视图释放整个实例。需要提前结束一组工作时，创建并保存 `child(label)` 返回的 `ChildLifetime`。

| 原子能力 | 承诺 |
| --- | --- |
| `use(resource)` | 捕获标准释放方法，成功登记后返回原资源 |
| `defer(cleanup)` | 登记最终释放函数，返回可提前释放的句柄 |
| `child(label)` | 创建由父树拥有的子 Lifetime |
| `spawn(task)` | 启动可取消后台任务；`result` 以任务结果完成，失败同时交给 Host 报告器 |
| `run(task, signal?)` | 为调用方运行受所有者管理的工作；关闭或调用方的 `signal` 都会取消它，关闭时还会等待它。返回的 Promise 以任务结果完成；失败（包括准入失败）只通过它拒绝，不会交给 Host 报告器 |
| `acquire(factory)` | 创建前登记义务；返回的 Promise 以被接管的资源完成 |
| `interrupt(interruptWork)` | 登记排空工作之前必须执行的中断操作 |
| `signal` | 合作式取消信号 |
| `child[Symbol.asyncDispose]()` | 提前关闭自己创建的子树，加入同一次退出 |

子 Lifetime 的释放义务属于创建它的父 Lifetime。Task、`defer`、`interrupt`、事件监听、Contribution，以及已有 Lifetime 所有者的贡献视图订阅，其返回句柄也只控制原来的登记。`use` 和 `acquire` 拒绝接管这些控制句柄，无论句柄是否已经完成；直接调用句柄的标准释放方法即可提前结束原操作或解除登记，不会创建第二条释放义务。

同一个外部资源对象同一时刻只有一个 Lifetime 所有者。接管先占用资源身份，再读取释放方法。即使该方法的 getter 把同一个对象交给另一个 Lifetime，第二次接管也会被拒绝。释放仍在进行、已经超时或已经失败时，原所有者继续承担义务；只有实际释放成功后才能重新接管该对象。调用方应将共享资源交给一个明确的 Lifetime，并通过服务参数传递使用权。

`Symbol.dispose` 必须同步完成；异步释放应使用 `Symbol.asyncDispose`。同步回调返回 Promise 或其他 thenable 会以 TypeError 拒绝，失败释放仍归原 Lifetime；被拒绝的异步结果仍会被观察，不会变成未处理拒绝。异步结果一律按标准 Promise 语义解析。

退出先封闭入口、撤销发布并传播取消，发起全部中断并等待它们完成，再等待使用中的工作与创建义务，最后逆序释放资源。用 `interrupt` 关闭阻塞读取的通道，用 `defer` 执行任务退出后才能进行的最终销毁。

封闭新入口与取消已有工作是两个不同阶段。Engine 先封闭受影响代次，再按依赖顺序等待消费者退出，因此提供者可能已 sealed，但 signal 尚未取消。此时新的 `acquire` 仍会被拒绝；此前已登记的获取可以完成并交付资源，让消费者完成最后的 flush。只有原 signal 真正取消后，迟到资源才会被回收，并以该 signal 的原始原因拒绝。工厂的独立失败仍按实际错误传播。

对于当前运行环境的原生 Promise，插件 setup、资源获取、受管任务和清理都等到回执实际结算。需要保留 SDK 回执对象及其方法时，使用 `lifetime.track(start)`。

Host 变更遇到受影响的前台借用时以 `HOST_BUSY` 拒绝。显式释放子 Lifetime 会立即封闭入口和撤回发布，然后等待已经接纳的借用完成。隔离已经撤销可用性：实际消费者退出后，Engine 会让该代次进入退出并取消已接纳的前台工作。中断可以帮助这些工作解除阻塞，但最终资源释放仍等待它们真实结束。因此，等待借用排空的代次处于 `disposing`；仍等待消费者的提供者保持 `sealed`，其原 signal 尚未取消。

```ts
const connection = await lifetime.acquire(async (signal) => openConnection(signal));
lifetime.interrupt(() => connection.interruptRead());
lifetime.spawn((signal) => connection.readUntilClosed(signal));
```

接管完成后，返回的 Promise 以 Lifetime 捕获释放方法的那个资源完成。

`acquire<Result>` 的类型参数表示工厂返回类型，`Awaited<Result>` 必须满足 `Resource`。通常让 TypeScript 推断即可；显式标注异步工厂时，类型参数应包含 `Promise`，例如 `acquire<Promise<Connection>>`。泛型转发也必须能证明最终结果是资源：仅声明 `Result extends Resource` 不足以排除自身可释放、却结算为数字的 `Promise<number>`。

`Task<T>.result` 是 `Promise<T>`；对于回调结果类型 `Result`，`host.use` 和 `ContributionView.use` 返回 `Promise<Awaited<Result>>`。失败以原原因拒绝 Promise。结果不新增资源所有者，也不延长借用。任务与获取在登记义务之后异步启动；前台借用的回调同步进入。

清理失败不能宣称已经干净退出。Lifetime 保留失败释放和未完成工作；Host 的 `unresolved` 投影仍被保留的运行代次。子树没有成功退出时，不能释放它仍可使用的父资源；同理，未退出消费者的传递提供者必须保留，独立分支则继续安全清理。正在使用的前台借用也不能被强制销毁。

通过 child 或 defer 句柄提前释放时，清理失败同样使整个 Host 进入隔离。Lifetime 上报释放失败，Engine 先撤销可用性，再捕获错误诊断并清理独立安全分支；直接调用者仍收到原释放失败，Host 的错误报告端口接收隔离结果。准备中或恢复中的候选也归这次退出处理，不能在故障之后提交。

`shutdownTimeoutMilliseconds` 为正数且最多为 2,147,483,647 毫秒（原生计时器上限）；不设置即不限制等待时间。超时只结束等待，不证明底层工作已停止。借用排空或消费者真正成功退出后，Engine 继续推进同一次退出，包括超时前尚不能启动的首次释放；失败清理绝不自动重试。隔离是整个 Host 的终止状态，迟到完成只更新诊断，不恢复服务，也不推进 `stateRevision`。AbortSignal 无法强杀任意 JavaScript；硬终止需要实际执行隔离。应用的处置和替换前提见[隔离后的应用处理](./transactions.md#quarantine)。

暂缓的前台排空，以及已经到期但真实工作仍未结束的消费者回执，不会阻止初次隔离失败返回。未完成所有权仍在诊断中可见。如果持续退出随后出现新的失败，诊断会更新，Host 错误报告端口也会收到该失败，但不会再次改变健康状态。已经通过其所属退出回执返回的同一失败不会重复报告。

子 Lifetime 的关闭截止时间独立生效。即使根已经进入关闭流程，子截止时间到期仍立即使整个 Host 隔离；子清理赶在根截止时间之前完成，也不能让停止或更新成功。Lifetime 保留对真实子清理工作的等待，Engine 依据失败来源保持唯一的终态隔离，父资源和服务提供者不会因子等待回执超时而被提前释放。

首条隔离快照已经包含触发隔离的子 Lifetime `shutdown` 记录。Lifetime 的 `unresolved` 按 `kind` 区分释放登记与关闭等待：`cleanup`、`interrupt`、`publication` 携带原登记的数值 `id`；`shutdown` 表示 Lifetime 自身等待超时，不带登记 `id`。读取身份前先按 `kind` 缩窄。

Lifetime 通过自己拥有的任务和子树直接传播取消，不依赖公开信号上的事件监听器。

`dougong/advanced` 的 `onAbort(signal, callback)` 只接受同步回调。若回调返回 Promise 或其他 thenable，它会先观察该异步结果，再以 TypeError 拒绝协议误用。信号已经取消时，回调错误直接从 `onAbort` 抛出；随后才取消时，错误沿原生 AbortSignal 的事件错误通道报告。需要等待的中断或清理应交给 `lifetime.interrupt` 或 `lifetime.defer` 登记。

成功退出后，每个 Lifetime 都暴露自己已经中止的信号。保留子树句柄不会再保留原控制器及其监听器；其他已退出子树也不能通知这个信号的监听器。

每次独立退出创建独立的取消原因，同一次树形取消向后代传播同一原因。操作应保存开始时取得的 signal，并用它判断该操作的取消；`spawn` 和 `acquire` 已把对应信号传给回调。成功退出后的句柄暴露脱离原资源图的已取消信号，不再用于重建此前操作的原因身份。

事件、贡献和日志方法由创建它们的 Lifetime 统一撤销。它们本身不计入快照的 `cleanups`。清理回调执行期间仍可写日志。关闭工作实际结束时，即使子资源释放失败导致父清理无法执行，保留的日志方法也会失效。单独发生等待超时不会提前切断仍在执行的清理。

Task 自己拥有后台异常报告。前台 `host.use` 和贡献 `use` 的失败传播给调用者；不要把同一个错误再次作为后台失败抛出。任务完成和借用释放都以交给调用者的同一个 Promise 为准。Lifetime 快照中的任务数、中断数、借用数和未完成义务是资源事实的只读投影。事件监听器、快照订阅者和错误回调的 JavaScript `this` 不携带内部所有者；请使用插件显式获得的能力。

`host.diagnostics.get().installations` 只投影已提交的 Installation。`running` 行同时包含同一 Instance 的 `generation` 与 `lifetime`；`stopped`、`quarantined` 行的两者均为 `undefined`；`changing` 行可以保留两者，也可以两者都不存在。`pending` 与 `removed` 属于 Installation 句柄状态，不会出现在这份已提交集合中。

`isCancellationReason(signal, error)` 只在原生信号已经取消且错误携带同一个取消原因时成立：错误本身就是 `signal.reason`，或者错误是名为 `AbortError` 的 Error，且自有数据属性 `cause` 就是这个原因。后一种形式覆盖 Node 异步计时器等保留取消原因的接口。仅有 `AbortError` 名称不足以证明因果；独立错误不会因为稍后发生取消而被省略。自定义适配器应保留真正的取消原因，不能用错误名称推断来源，也无需包裹独立失败来避免误判。

对于不可取消的外部操作，示例的 `acquireForLifetime` 将代次等待与底层操作完成分开：代次可以停止等待，而较长寿命的操作所有者继续等待并回收迟到结果。该业务策略由 `spawn`、`defer` 和 AbortSignal 组合，核心不隐藏资源义务。

示例使用 Host 提供的两个 Lifetime。操作所有者在启动前登记回收义务。目标 Lifetime 接受清理后独自负责释放。如果目标在等待期间封存，操作所有者会回收迟到的资源，释放失败会进入它的停机诊断。

例子在外部操作开始前就在长寿命操作所有者上登记回收义务。代次接受资源后，释放权移交给代次；若操作所有者在移交前退出、代次已退出或登记被拒绝，均由原所有者回收。创建未成功是任务错误；已取得资源却回收失败则仍是未完成的清理义务，Host 不能报告已正常停止。

发布项的公开句柄和 Lifetime 退出都经过同一个撤回记录。只有同步撤回成功后才能解除登记；失败携带原始原因上报并保留在所属子树中。父级诊断提供错误快照。
