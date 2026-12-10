# 应用代码消费

应用与代理通过稳定契约使用当前运行代次。`host.use` 在同步边界取得一个借用，等待回调的完整结果后释放。会破坏借用代次的变更返回 [`HOST_BUSY`](../reference/errors.md)；获准切换并封闭入口后，受影响代次拒绝新借用。未受影响的代次可以继续服务。

```ts
const answer = await host.use(SEARCH, async (search) => {
  return await search.query("Dougong");
});
```

`host.use` 与贡献 `use` 返回的 Promise 以回调结果完成，失败仍拒绝 Promise。结果不延长借用。回调中不要把服务引用保存到长期全局变量。TypeScript 无法阻止引用逃逸；API 定义的是调用期间的生命周期承诺。

贡献中的可执行函数也要借用其所有者：

```ts
const commands = host.contributions(COMMANDS);
const entry = commands.get()[0];
if (entry !== undefined) {
  await commands.use(entry, (command) => command.run());
}
```

`get()` 返回按发布顺序排列的冻结 `ContributionEntry` 数组，每项给出贡献方 `installation` 与其 `key`。保留快照不会保留处理函数。枚举这些条目，通过 `await commands.use(entry, command => command.title)` 读取要展示的标题。用户执行命令时再借用当前值。`use` 借用当前已发布的条目，不可用时返回 rejected Promise。条目的值更新或被替换，即使条目不变，也发布新的快照。Host 切换期间，仍接纳借用的提供方继续提供上次发布的值，待提交后切换到更新值。

`host.diagnostics.get()` 是读取 Host 稳定快照的唯一入口。订阅不会立即重放，通知没有载荷，回调中调用 `get()` 读取。未变化的部分保持原有对象：只有某个 Installation 自身变化时，它的条目才会替换，观察者可以按引用比较条目。取消订阅时，从 `dougong` 导入 `disposeSymbol` 并调用 `subscription[disposeSymbol]()`。错误诊断使用有界的 `RecordedFailure`，不保留插件异常里的任意资源图。

要在隔离后显示贡献，请在 Host 健康时取得 `host.contributions(point)` 的视图。隔离后新调用会同步抛出 [`HOST_QUARANTINED`](../reference/errors.md)。已有视图和诊断会继续交付迟到的变化。退出义务完成并交付最终通知后，`get()` 保留最终快照，原订阅自动解除。普通 `stop()` 后 Host 仍可重启。[隔离后的处理](./transactions.md#quarantine)

向用户展示 `plan.report` 中的绑定变化、受影响的安装和执行顺序，再把同一份 Plan 交给 `host.apply`。基线修订失效时重新规划。

`host.change()` 返回只能登记意图的冻结对象。应用不能提取其底层操作列表、安装记录或提交权限。尚未提交的 Installation 也不持有 Host；只有提交后的句柄才投影 Engine 状态。
