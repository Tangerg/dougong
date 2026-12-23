# 计划与执行

所有安装变更都经过 `ChangeSet → Plan → apply`。`start` 与 `stop` 编译为同一个 Engine 状态转换。

```ts
const change = host.change();
change.replace(installation, { plugin: nextPlugin, configuration: nextConfiguration });
const plan = await host.plan(change);
inspectBeforeApplying(plan.report);
const result = await host.apply(plan);
console.log(result.stateRevision, result.affectedInstallations);
```

## 规划 {#planning}

`host.plan(change, signal?)` 检查分组和服务绑定，按变更顺序验证新增或修改的配置，计算受影响范围，生成只读的 [`PlanReport`](../reference/core-api.md#plan-report)。规划不运行 setup、不获取资源、不发布监听，因此 schema 验证器应当没有外部副作用。声明不成立时 `plan()` 直接拒绝，Core 只签发可执行的 Plan。

验证等待期间若另一个操作已提交，规划以 [`PLAN_STALE`](../reference/errors.md) 拒绝，Host 隔离时以 [`HOST_QUARANTINED`](../reference/errors.md) 拒绝，不再等待验证器。取消 `signal` 以原因拒绝这次规划。这些情况下草案中的待安装项都变为 `removed`，应根据当前 Host 重新创建变更。

Plan 只能由签发它的 Host 使用一次，且只对签发时的 `stateRevision` 有效。apply 在任何副作用之前检查这三点；报告是数据，复制它不能重新获得执行权限。

## 执行和结果 {#execution}

apply 先检查受影响代次是否有前台借用。有借用时以 [`HOST_BUSY`](../reference/errors.md) 拒绝，不产生副作用，也不消费 Plan；等工作结束且修订未变时可以再次 apply。不要在被借用的服务回调里等待会移除它自己的变更。

获准执行后，Engine 封闭受影响的旧代次，按依赖顺序让它们退出，再准备候选 Instance。一个 setup 在自己的提供者全部就绪后立即开始，不等待无关的 setup。所有候选准备成功后，监听、贡献、服务与来源一起发布。提交或恢复成功后，读到新 `stateRevision` 时就能读到同一版本的诊断快照并借用正在运行的服务，旧 Plan 的 `revisionSignal` 也已取消。停止态的 Host 只提交声明，下次 `start()` 才运行 setup。

修改配置或替换实现时，只要提供的服务 ID 列表和所需的服务 ID 列表保持原顺序，各项服务的可选性也不变，Core 就沿用已提交的绑定。插件可以重命名输入和输出字段，也可以调整扩展点。每次 setup 都按本次声明注入依赖。受影响的运行中插件仍会重启。

| 结果 | 调用者观察 |
| --- | --- |
| 成功，包括无须变更 | resolve `{ stateRevision, affectedInstallations }`；无变更时修订不变 |
| 预检拒绝 | reject，按错误码处理；带结果分类时 `details.outcome` 为 `rejected` |
| 候选失败，已恢复旧声明 | reject [`TRANSITION_FAILED`](../reference/errors.md)，`details.outcome` 为 `restored` |
| 无法安全恢复 | reject，`details.outcome` 为 `quarantined`，见[隔离](#quarantine) |

候选失败时，Engine 清理候选，并用已验证的配置重建旧声明。重建产生新的 Instance，不会复活已释放的对象。原子性只针对框架发布的状态，插件已经发出的网络请求或文件写入不会回滚。

`apply(plan, signal?)` 与 `start(signal?)` 可以取消。排队时取消，Plan 仍可再次使用。执行开始后，取消送达正在准备的 Lifetime，Engine 按失败流程清理并恢复，结果是 `restored` 或 `quarantined`。因取消而恢复时，`cause` 保留原取消原因。如果 setup 在恢复前还独立失败，`cause` 会报告该失败，事务按失败处理。发布开始后的取消不会改写结果。用 `isRestoredCancellation(signal, error)` 识别已恢复的取消，用 `isCancellationReason(signal, error)` 识别执行前的取消。

某个 setup 失败或调用方取消时，Engine 先封闭所有仍在运行的 setup，把同一取消原因传给它们的 Lifetime、子作用域和关联任务，再触发取消回调。此后不再启动新的 setup，由某个 setup 同步触发的取消也是如此。Engine 会等待已启动的工作结束，已就绪的提供者仍可供消费者清理时使用。

启动或变更尚未结算时，`stop()` 与 `host[Symbol.asyncDispose]()` 以 `HOST_BUSY` 拒绝，以免 setup 或清理回调等待自己。应用应取消自己持有的执行请求，再等待其结果。

两个选项都接受 `ScheduleDeadline`。每次调度都启动一个独立的计时任务并同步返回 `Disposable`。期限到达时调用 `expire`，对应阶段结束时库释放计时任务。省略选项表示没有期限。正常启动不受这两个选项限制。

调度器可以在返回前调用 `expire`。库会先验证返回的释放句柄，再让这次到期生效。调度器抛错或返回无效句柄时，调用方收到注册失败的原因。重复调用和撤销后的调用均无效。

| Host 选项 | 约束 |
| --- | --- |
| `shutdownDeadline` | 每次等待 Instance 或子 Lifetime 退出，不是整个 Host 的总时限 |
| `restorationDeadline` | 失败后重建旧声明的整个准备阶段 |

期限到达只结束等待，真实义务仍被保留，Host 进入隔离。要让不合作的恢复 setup 最终产生失败回执，需要同时设置两个预算。

应用可以使用原生定时器或自己的调度器。使用原生定时器时，应用应先按运行时的限制校验延迟。

```ts
import { createHost, type ScheduleDeadline } from "dougong";

function afterMilliseconds(delay: number): ScheduleDeadline {
  if (!Number.isFinite(delay) || delay <= 0 || delay > 2 ** 31 - 1)
    throw new RangeError("Invalid timer delay");
  return (expire) => {
    const timer = setTimeout(expire, delay);
    return { [Symbol.dispose]: () => clearTimeout(timer) };
  };
}

const host = createHost({
  shutdownDeadline: afterMilliseconds(5000),
  restorationDeadline: afterMilliseconds(10000),
});
```

## 隔离后的应用处理 {#quarantine}

清理或恢复失败、无法保证整张执行图一致时，Host 进入 `quarantined`。**这是整个 Host 的终态：没有解除隔离、原地恢复或自动重试清理的入口。**[设计理由](../reference/architecture.md#quarantine)

隔离后，仍可安全释放的部分继续释放。每个失败只交付一次：

- 命令执行期间出现的失败由该命令返回。其余释放结束或到期后，命令以 [`HOST_QUARANTINED`](../reference/errors.md) 拒绝，`cause.errors` 按发生顺序列出每个失败，`details.phase` 指出命令中断在 `stop`、`prepare` 还是 `restore`。
- 没有命令在执行时，`onError` 收到同样的报告，`details.phase` 为 `release`。
- 报告之后才出现的失败逐个交给 `onError`，`cause` 是原错误。

| 隔离后操作 | 行为 |
| --- | --- |
| `host.diagnostics.get()` | 读取状态与错误；迟到的失败追加到 `error.errors` |
| `host.instances.get()` | 读取仍被保留的 Instance 及其义务 |
| 两个视图的 `subscribe()` | 观察迟到进度；全部义务结束、最终通知交付后自动结束 |
| `installation(id)`、`group(id)` | 读取保留的身份与来源，不代表可执行权限 |
| `change()`、`plan()`、`apply()`、`start()`、`stop()`、`[Symbol.asyncDispose]()` | 以 [`HOST_QUARANTINED`](../reference/errors.md) 拒绝 |
| `host.use()` | 返回以 `HOST_QUARANTINED` 拒绝的 Promise |
| `host.useSync()` | 同步抛出 `HOST_QUARANTINED` |
| `host.contributions(point)` | 新调用同步抛出 `HOST_QUARANTINED`，即使先前已取得同一扩展点的视图 |
| 原有 Host 视图的 `get()` | 继续观察撤回进度，封闭后仍能读取最终快照 |
| 原有 Host 视图尚未封闭 | `retain(entry)` 返回 `undefined`，`use(entry, callback)` 以 `CONTRIBUTION_UNAVAILABLE` 拒绝。新订阅仍可观察迟到进度 |
| 原有 Host 视图已封闭 | `retain` 和 `subscribe` 抛出 `LIFETIME_DISPOSED`，`use` 以该错误码拒绝 |

Engine 在发布隔离状态前封闭所有代次的新借用。已有借用仍须归还。所有待处理义务结束且最终通知送达后，Host 才封闭观察视图。插件自己的视图随其所属 Lifetime 退出。

尚未规划的 ChangeSet 被撤销，其中未提交的 Installation 变为 `removed`。判断可用性要读 `host.status` 或诊断快照的 `status`。贡献列表为空、某个借用失败或 `host.instances` 清空都无法单独说明 Host 是否健康。

应用在管理该 Host 的边界处理：

1. 停止向它分派请求，将对应功能标记为不可用。不要重放 apply、start、stop 或 Platform 激活。
2. 保存 `host.diagnostics.get()`、`host.instances.get()` 与失败结果，记录 installation、generation、阶段和未完成义务。
3. 由执行器的真正所有者回收旧边界。运行在 Worker 或进程中的插件由其监督者终止；同一 realm 中无法证明已停止的代码，不能靠创建新 Host 安全接管。
4. 确认需要独占的外部资源可以接管后，从应用保存的声明、配置或 Artifact 选择创建新 Host。诊断快照不含配置和模块，不能当作恢复镜像。

需要独立可用性的功能应事先放在不同 Host；需要强制终止时，配套真实的执行隔离。
