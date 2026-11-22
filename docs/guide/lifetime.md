# 生命周期与资源

Lifetime 以组合构成资源树。根由 Instance 创建，插件通过 `child(label)` 创建子所有者。插件通过根视图 `context.lifetime` 登记资源和任务；只有 Engine 能停止 Instance。插件不能通过该视图释放整个实例。需要提前结束一组工作时，创建并保存 `child(label)` 返回的 `ChildLifetime`。

应用在装配入口用 `createResourceAuthority()` 创建资源域，并通过必填的 `HostOptions.resourceAuthority` 传给该域内所有 Host。独立打包的 Core 副本也必须接收同一个 authority 对象；该协议按结构接入，不依赖某份 Core 的类身份。Core 不选择隐式默认域。

```ts
import { createHost, createResourceAuthority } from "dougong";

const resourceAuthority = createResourceAuthority();
const applicationHost = createHost({ resourceAuthority, name: "application" });
const deliveryHost = createHost({ resourceAuthority, name: "delivery" });
```

ResourceAuthority 只裁决资源身份的接管预约与控制句柄来源。Lifetime 仍拥有实际任务、资源释放及结算义务。共享 authority 不允许多个 Lifetime 同时接管同一资源；它让不同 Host 和 Core 副本在同一处拒绝重复接管。不要为共享资源的每个 Host 分别创建 authority。不同 authority 是明确独立的域，无法互相检查裸对象；跨域应只传递使用权，释放仍由原所有者负责。

Host 一次性捕获 authority 的各个方法，并保留原接收者。`claim`、`markControlHandle` 及返回的 claim 释放回调都必须同步完成。即使资源 disposer 已经成功，claim 释放失败仍会保留失败的 Lifetime 义务并隔离 Host，两步都不会重试。若 disposer 捕获与 reservation 回滚同时失败，两项错误都会保留在失败记录中。控制句柄登记完成后才调度任务的用户函数，登记失败不会启动无主工作。

贡献视图和订阅把 Store 引用直接登记为 Lifetime 的同步清理义务。Lifetime 先准入引用创建，并在控制登记调用应用代码之前持有清理记录。提前释放和退出结算同一条记录，不再为内部记账申请外部资源 claim。清理失败仍由原 Lifetime 持有；重复释放再次抛出原始原因且不重试，包括原因为 `undefined` 的情况。登记被拒绝时只归还自己的引用，不影响其他视图。若登记和清理同时失败，`AggregateError` 按此顺序保留两项原因。

claim 释放回执只允许发起一次释放。重入不会再次调用外部回调，后续调用复用已完成的结果；失败时再次抛出同一原因。成功后的回执断开资源与外部释放回调的引用。监听器和贡献先登记到 Lifetime，再调用控制句柄登记协议；该协议即使重入退出，也会撤回已登记的发布项。登记失败时立即撤回，撤回失败则由原 Lifetime 保留同一义务，不能再次发布或重试撤回。

Lifetime 句柄先确立所有者身份，再调用控制句柄登记协议。登记回调可以把监听器和贡献归属于刚创建的子 Lifetime。若登记拒绝该子 Lifetime，它会立即停止接收工作并开始退出；父 Lifetime 仍等待实际回滚，清理失败时保留原义务。实际退出成功后，authority 和通知回调的引用一并断开，保留终态句柄不会经这些协作者保留 Host。

| 原子能力 | 承诺 |
| --- | --- |
| `use(resource)` | 捕获标准释放方法，成功登记后返回原资源 |
| `defer(cleanup)` | 登记最终释放函数，返回可提前释放的句柄 |
| `child(label)` | 创建由父树拥有的子 Lifetime |
| `spawn(task)` | 启动可取消后台任务；`result` 以冻结的 `{ value }` 回执完成，失败同时交给 Host 报告器 |
| `run(task, signal?)` | 为调用方运行受所有者管理的工作；关闭或调用方的 `signal` 都会取消它，关闭时还会等待它。以冻结的 `{ value }` 回执完成；失败（包括准入失败）只通过返回的 Promise 拒绝，不会交给 Host 报告器 |
| `acquire(factory)` | 创建前登记义务；返回的 Promise 以冻结的 `{ resource }` 回执完成 |
| `interrupt(interruptWork)` | 登记排空工作之前必须执行的中断操作 |
| `signal` | 合作式取消信号 |
| `child[Symbol.asyncDispose]()` | 提前关闭自己创建的子树，加入同一次退出 |

子 Lifetime 的释放义务属于创建它的父 Lifetime。Task、`defer`、`interrupt`、事件监听、Contribution，以及已有 Lifetime 所有者的贡献视图订阅，其返回句柄也只控制原来的登记。同一资源域中的 `use` 和 `acquire` 拒绝再次接管这些句柄，无论目标是否为原 Lifetime、是否来自另一份 Core，也无论句柄是否已经完成。控制句柄来源不会随原操作结束而清除。直接调用句柄的标准释放方法即可提前结束原操作或解除登记，不会创建第二条释放义务。

同一资源域也只允许一个 Lifetime 接管同一个外部资源对象。重复调用 `use`、并发 `acquire` 或从释放方法的 getter 重入登记都会被拒绝。释放仍在进行、已经超时或已经失败时，原所有者继续承担义务；只有实际释放成功后才能重新接管该对象。调用方应将共享资源交给一个明确的 Lifetime，并通过服务参数传递使用权。

`Symbol.dispose` 必须同步完成；异步释放应使用 `Symbol.asyncDispose`。同步回调返回受支持的 Promise 或 thenable 会被拒绝，失败释放仍归原 Lifetime。Core 与 Reactive 共用同一个异步结果协议：原型链包含当前 realm 的 `Promise.prototype` 时，使用内建 `then` 验证原生品牌并观察实际结算，包括本 realm 的子类；自有 `then` 不能替代这个结算。其他对象只捕获一次可调用的 `then`，保留原 receiver，并按标准结构 thenable 规则递归解析。`Symbol.toStringTag` 只描述展示名称，既不参与协议选择，也不执行其 getter。

结构协议每次交付后续结果时，都按同一规则选择下一层协议。结构包装不能让本地原生 Promise 改由公开 `then` 结算，也不能再次解析其已完成载荷。每个结构层只接受首次完成回调；接纳一个尚未完成的结果，不代表所属工作或释放义务已经结算。

协议选择不修改传入对象。继承当前 realm 的 `Promise.prototype` 就选择内建协议；没有原生内部状态的伪造对象不能改走结构协议。循环原型链明确失败。内建协议的 `constructor` 或 `Symbol.species` 阻止观察时，错误只传播一次，不尝试另一套协议，此时不能保证接住原 Promise 的拒绝，资源所有者仍保留失败的释放义务。跨 realm 的 Promise 通过其公开 `then` 接入；隐藏或破坏该方法不在保证范围内。若跨 realm 交付的值带有可变或可执行的 `then`，应在来源 realm 先把值放进普通数据容器，再交付该 Promise。完全替换本 realm Promise 的原型链也失去内建协议保证。

退出先封闭入口、撤销发布并传播取消，发起全部中断并等待它们完成，再等待使用中的工作与创建义务，最后逆序释放资源。用 `interrupt` 关闭阻塞读取的通道，用 `defer` 执行任务退出后才能进行的最终销毁。

封闭新入口与取消已有工作是两个不同阶段。Engine 先封闭受影响代次，再按依赖顺序等待消费者退出，因此提供者可能已 sealed，但 signal 尚未取消。此时新的 `acquire` 仍会被拒绝；此前已登记的获取可以完成并交付资源，让消费者完成最后的 flush。只有原 signal 真正取消后，迟到资源才会被回收，并以该 signal 的原始原因拒绝。工厂的独立失败仍按实际错误传播。

正常的破坏性变更与显式子树释放，在受影响的前台借用仍活动时拒绝。隔离已经撤销可用性：实际消费者退出后，Engine 会让该代次进入退出并取消已接纳的前台工作。中断可以帮助这些工作解除阻塞，但最终资源释放仍等待它们真实结束。因此，等待借用排空的代次处于 `disposing`；仍等待消费者的提供者保持 `sealed`，其原 signal 尚未取消。

```ts
const { resource: connection } = await lifetime.acquire(async (signal) => openConnection(signal));
lifetime.interrupt(() => connection.interruptRead());
lifetime.spawn((signal) => connection.readUntilClosed(signal));
```

工厂结果只在上述协议边界解析一次。接管完成后，`receipt.resource` 就是 Lifetime 捕获释放方法时的那个对象。用回执交付，避免 Promise 再次把资源当作 thenable 解析成别的值。原先直接接收资源的调用方按上例解构 `resource`。

`acquire<Result>` 的类型参数表示工厂返回类型，`Awaited<Result>` 必须满足 `Resource`。通常让 TypeScript 推断即可；显式标注异步工厂时，类型参数应包含 `Promise`，例如 `acquire<Promise<Connection>>`。泛型转发也必须能证明最终结果是资源：仅声明 `Result extends Resource` 不足以排除自身可释放、却结算为数字的 `Promise<number>`。

`Task<T>.result` 返回 `Promise<ResolvedValue<T>>`，其中 `T` 表示最终数据类型；`host.use` 和 `ContributionView.use` 对于回调结果类型 `Result` 返回 `Promise<ResolvedValue<Awaited<Result>>>`，嵌套的 Promise 类型会先解析再交付。`ResolvedValue<T>` 只有只读的 `value`，成功回执被冻结。调用方通过 `const { value } = await task.result` 或 `const { value } = await host.use(token, callback)` 取得结果。失败仍以原原因拒绝 Promise。回执保存已完成结果的身份，不再次解析它的 `then`，也不新增资源所有者或延长借用。任务与获取仍在登记义务之后异步启动；前台借用的回调仍同步进入。

清理失败不能宣称已经干净退出。Lifetime 保留失败释放和未完成工作；Host 的 `unresolved` 投影仍被保留的运行代次。子树没有成功退出时，不能释放它仍可使用的父资源；同理，未退出消费者的传递提供者必须保留，独立分支则继续安全清理。正在使用的前台借用也不能被强制销毁。

通过 child 或 defer 句柄提前释放时，清理失败同样使整个 Host 进入隔离。Lifetime 上报释放失败，Engine 先撤销可用性，再捕获错误诊断并清理独立安全分支；直接调用者仍收到原释放失败，Host 的错误报告端口接收隔离结果。错误对象的 getter 不能趁诊断捕获重新借用 Service。准备中或恢复中的候选也归这次退出处理，不能在故障之后提交。

`shutdownTimeoutMilliseconds` 为正数且最多为 2,147,483,647 毫秒（原生计时器上限）；不设置即不限制等待时间。超时只结束等待，不证明底层工作已停止。借用排空或消费者真正成功退出后，Engine 继续推进同一次退出，包括超时前尚不能启动的首次释放；失败清理绝不自动重试。隔离是整个 Host 的终止状态，迟到完成只更新诊断，不恢复服务，也不推进 `stateRevision`。AbortSignal 无法强杀任意 JavaScript；硬终止需要实际执行隔离。应用的处置和替换前提见[隔离后的应用处理](./transactions.md#quarantine)。

暂缓的前台排空，以及已经到期但真实工作仍未结束的消费者回执，不会阻止初次隔离失败返回。未完成所有权仍在诊断中可见。如果持续退出随后出现新的失败，有界诊断会更新，Host 错误报告端口也会收到该失败，但不会再次改变健康状态。已经通过其所属退出回执返回的同一失败不会重复报告。

子 Lifetime 的关闭截止时间独立生效。即使根已经进入关闭流程，子截止时间到期仍立即使整个 Host 隔离；子清理赶在根截止时间之前完成，也不能让停止或更新成功。Lifetime 保留对真实子清理工作的等待，Engine 依据失败来源保持唯一的终态隔离，父资源和服务提供者不会因子等待回执超时而被提前释放。

Lifetime 的 `unresolved` 按 `kind` 区分释放登记与关闭等待：`cleanup`、`interrupt`、`publication` 携带原登记的数值 `id`；`shutdown` 表示 Lifetime 自身等待超时，不带登记 `id`。读取身份前先按 `kind` 缩窄。

取消以原生 AbortSignal 的状态为准。手动派发名为 `abort` 的事件不会取消子树或任务，也不会使它们错过随后真正的取消。Lifetime 通过自己拥有的任务和子树传播取消；公开信号的监听器阻止事件派发，也不能阻止这些结构化的取消。

`dougong/advanced` 的 `onAbort(signal, callback)` 只接受同步回调。若回调返回受支持的 Promise 或 thenable，它会先观察该异步结果，再以 TypeError 拒绝协议误用。信号已经取消时，回调错误直接从 `onAbort` 抛出；随后才取消时，错误沿原生 AbortSignal 的事件错误通道报告。需要等待的中断或清理应交给 `lifetime.interrupt` 或 `lifetime.defer` 登记。

成功退出后，每个 Lifetime 都暴露自己已经中止的信号。保留子树句柄不会再保留原控制器及其监听器；其他已退出子树也不能通知这个信号的监听器。

每次独立退出创建独立的取消原因，同一次树形取消向后代传播同一原因。操作应保存开始时取得的 signal，并用它判断该操作的取消；`spawn` 和 `acquire` 已把对应信号传给回调。成功退出后的句柄暴露脱离原资源图的已取消信号，不再用于重建此前操作的原因身份。

Task 自己拥有后台异常报告。前台 `host.use` 和贡献 `use` 的失败传播给调用者；不要把同一个错误再次作为后台失败抛出。任务完成和借用释放都以交给调用者的同一个 Promise 为准。Lifetime 快照中的任务数、中断数、借用数和未完成义务是资源事实的只读投影。事件监听器、快照订阅者和错误回调的 JavaScript `this` 不携带内部所有者；请使用插件显式获得的能力。Lifetime 在公开任务或获取结果前就登记自己的等待，给返回的 Promise 装饰方法不会提前解除所有权。

内部 setup 准备也按同一原生结果协议观察任务回执。authority 在控制登记时装饰公开 Promise 的 `constructor` 或 `then`，不能替代实际 setup 的完成或失败，也不能提前发布 Service；阻止原生观察的 `constructor` 或 species 仍按协议失败处理。

`host.diagnostics.get().installations` 只投影已提交的 Installation。`running` 行同时包含同一 Instance 的 `generation` 与 `lifetime`；`stopped`、`quarantined` 行的两者均为 `undefined`；`changing` 行可以保留两者，也可以两者都不存在。`pending` 与 `removed` 属于 Installation 句柄状态，不会出现在这份已提交集合中。

`isCancellationReason(signal, error)` 只在原生信号已经取消且错误携带同一个取消原因时成立：错误本身就是 `signal.reason`，或者错误是名为 `AbortError` 的 Error，且自有数据属性 `cause` 就是这个原因。后一种形式覆盖 Node 异步计时器等保留取消原因的接口。仅有 `AbortError` 名称不足以证明因果；独立错误不会因为稍后发生取消而被省略。自定义适配器应保留真正的取消原因，不能用错误名称推断来源，也无需包裹独立失败来避免误判。

对于不可取消的外部操作，示例的 `acquireForLifetime` 将代次等待与底层操作完成分开：代次可以停止等待，而较长寿命的操作所有者继续等待并回收迟到结果。该业务策略由 `spawn`、`defer` 和 AbortSignal 组合，核心不隐藏资源义务。

该示例同样按统一结果协议观察 Task 与预留释放回执。接入方装饰 Promise 的公开方法不能提前交付资源、替换操作失败，或让操作 Task 越过尚未完成的回收。停止等待不等于外部操作或资源回收已经结束。

同一次交接中的资源共用一次释放尝试。目标的自定义 `defer` 即使保存清理回调后抛错，源侧回收与目标退出也只请求或等待这同一次释放；释放失败保留原义务，不会重试。目标登记正常返回后，源侧撤去自己的回收预约，后续操作所有者退出不会提前释放已移交的资源。成功释放会断开资源及释放函数引用，即使目标仍保留清理回调。

例子在外部操作开始前就在长寿命操作所有者上登记回收义务。代次接受资源后，释放权移交给代次；若操作所有者在移交前退出、代次已退出或登记被拒绝，均由原所有者回收。创建未成功是任务错误；已取得资源却回收失败则仍是未完成的清理义务，Host 不能报告已正常停止。

发布项的公开句柄和 Lifetime 退出都经过同一个撤回记录。只有同步撤回成功后才能解除登记；失败携带原始原因上报并保留在所属子树中。父级诊断提供有界错误快照。
