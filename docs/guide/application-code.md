# 应用代码消费

应用通过稳定契约借用当前运行代次。`host.use` 同步取得借用，等待回调结果后归还；返回的 Promise 以回调结果完成或以原因拒绝。不要把服务引用保存到回调之外，TypeScript 无法阻止引用逃逸，借用只在调用期间有效。

```ts
const answer = await host.use(SEARCH, async (search) => {
  return await search.query("Dougong");
});
```

借用期间，会破坏该代次的变更以 [`HOST_BUSY`](../reference/errors.md) 拒绝；未受影响的代次继续服务。

## 贡献

贡献中的可执行函数同样通过借用调用：

```ts
const commands = host.contributions(COMMANDS);
const entry = commands.get()[0];
if (entry !== undefined) {
  await commands.use(entry, (command) => command.run());
}
```

`get()` 返回按发布顺序排列的条目，只是 `installation` 与 `key` 数据，不持有处理函数。展示标题时用 `use` 读取，用户执行命令时再借用当前值。值更新时即使条目不变也会发布新快照。需要跨同步渲染持有值时，使用 `retain` 或 `retainContributions`，见 [Core API](../reference/core-api.md)。

## 诊断

`host.diagnostics.get()` 是读取 Host 快照的唯一入口。订阅不重放，通知没有载荷，回调中调用 `get()` 读取。只有某个 Installation 自身变化时它的条目才替换，可以按引用比较。取消订阅时从 `dougong` 导入 `disposeSymbol`，调用 `subscription[disposeSymbol]()`。错误以有界的 `RecordedFailure` 呈现，不保留插件异常里的资源。

隔离后新调用 `host.contributions(point)` 会抛错，因此要在隔离后仍能显示贡献，需在 Host 健康时取得视图。[隔离后的处理](./transactions.md#quarantine)

## 变更

`host.change()` 返回只能登记意图的冻结对象。向用户展示 `plan.report` 中的绑定变化、受影响的安装和执行顺序，再把同一份 Plan 交给 `host.apply`；基线修订失效时重新规划。
