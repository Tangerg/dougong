# 应用代码消费

应用借用当前已提交的服务。同步读取用 `host.useSync`，回调可能返回 Promise 时用 `host.use`。两者都在调用时取得借用。请把服务引用留在回调内，返回可独立使用的结果。TypeScript 无法阻止回调把服务引用保存到外部。

```ts
const available = host.useSync(SEARCH, (search) => search.available);
const answer = await host.use(SEARCH, async (search) => {
  return await search.query("Dougong");
});
```

`useSync` 在返回或抛错前归还借用。`use` 等到回调结果落定后归还。借用期间，影响该代次的变更以 [`HOST_BUSY`](../reference/errors.md) 拒绝，其他代次继续服务。同步回调中启动的后台工作若仍依赖服务，请改用 `use` 并返回覆盖完整工作的 Promise。

## 贡献

贡献中的可执行函数同样通过借用调用：

```ts
const commands = host.contributions(COMMANDS);
const entry = commands.get()[0];
if (entry !== undefined) {
  await commands.use(entry, (command) => command.run());
}
```

`get()` 按发布顺序返回 `installation` 与 `key`。同一扩展点内，这一对标识唯一确定一个位置。不同安装可以使用相同的键。选择、排序、冲突处理由读者决定。

### 如何识别发布

同一个位置可以多次发布。比较 `installation` 和 `key` 可以判断位置是否相同，比较条目对象的引用可以判断是否仍为同一次发布。需要执行当前版本时，直接以旧条目调用 `commands.use`。需要限定为原先选中的版本时，借用后再比较。

```ts
const selected = commands.get()[0];
if (selected) {
  using lease = commands.retain(selected);
  if (lease?.entry === selected) await lease.value.run();
}
```

`retainContributions` 返回的每一行都有 `entry` 和 `value`。收到通知后总是取得新行。即使 `previous.entry === current.entry`，旧行的 `value` 也已失效。若需要跨通知保存结果，可用 `entry` 标识发布，结果的复用和失效策略由应用决定。条目只含位置数据，无法保存或恢复一份租约。

### 选择借用方式

| 需要 | 做法 |
| --- | --- |
| 显示标题，以后再执行 | 用 `use` 取得标题，保存条目标识。执行时再用 `use` 借用当时的值 |
| 当前操作需要继续持有同一个值引用 | 调用 `retain(entry)`，检查 `undefined`，在 `finally` 里归还租约 |
| 多个读者观察同一选择 | 用 `retainContributions` 共享租约。来源通知后重新 `get()`，旧条目只能读取身份 |

一个处理器可以同步更新或撤回其他贡献。需要逐项分发时，先确定身份和顺序，再按应用策略逐项借用。来源通知可以在循环中途使旧选择失效。读取、筛选和释放的详细语义见 [Core API](../reference/core-api.md#贡献与事件)。

### 多个值的一致性

`host.stateRevision` 标记运行图的提交。插件运行时更新一个贡献可以单独触发发布。跨多次读取，尤其跨 `await`，不同来源可能已发生变化。若几个字段必须同版本发布，由它们的所有者一次提供完整的值。`batchSnapshotNotifications` 仅推迟通知投递。

## 启动与外部状态

`setup` 可以读取依赖并登记贡献。等 `host.start()` 或 `host.apply()` 成功后再对外发布应用状态。应用发布若分多步进行，后续步骤失败时应撤回已公开的引用并归还持有的租约，再关闭 Host。框架回滚不会撤销外部写入。

## 诊断

`host.diagnostics` 报告提交和状态，`host.instances` 报告每个 Instance 正在占用的资源。借用和任务只会通知后者，只关心提交的界面订阅前者即可。订阅不重放，通知没有载荷，回调中调用 `get()` 读取。可以按引用比较快照中的条目。移除前面的条目时，未变的 Installation、Group 和 Instance 会保留原有引用。即使复用同一 ID，新建的 Installation 或 Group 也会有新的条目。取消订阅时调用 `subscription[Symbol.dispose]()`。错误以有界的 `RecordedFailure` 呈现，不保留插件异常里的资源。

应用分派工作前应检查 `host.status`。进入 `quarantined` 后停止新工作，按照应用需求保留诊断。原有视图仍可用于观察释放进度。[隔离后的处理](./transactions.md#quarantine)

## 变更

`host.change()` 返回只能登记意图的冻结对象。向用户展示 `plan.report` 中的绑定变化、受影响的安装和执行顺序，再把同一份 Plan 交给 `host.apply`；基线修订失效时重新规划。
