# 变更与失败

```ts
import { configure, install, remove } from "dougong";

const plan = await host.plan([
  remove("formatter"),
  install("linter", { plugin: linter, configuration: { level: "strict" } }),
  configure("cache", { capacity: 128 }),
]);
for (const { installation, kind } of plan.changes) console.log(installation, kind);
await host.apply(plan);
```

一次变更是一组编辑，按顺序作用，一起提交：

| 编辑 | 作用 |
| --- | --- |
| `install(id, declaration)` | 安装插件。声明包含 `plugin`、`configuration` 和说明来源的 `origin` |
| `replace(id, declaration)` | 换成新的声明，保留 id 和位置 |
| `configure(id, configuration)` | 只更换配置 |
| `remove(id)` | 卸载 |

`origin` 由所有读取者共享，所以只能由基本值、数组和普通对象组成，其他值抛出 `TypeError`。例如，日期要写成时间戳或文本。

编辑只能由这四个函数产生，手写或复制的对象以 `TypeError` 拒绝。同一个编辑可以使用多次，也可以用于多个 Host。

`host.plan` 检查依赖并验证配置，不启动也不停止任何插件。`plan.changes` 列出受影响的 Installation：`kind` 是 `installed`、`updated`、`removed` 或 `restarted`，`previousOrigin` 和 `origin` 是变更前后的来源。

`restarted` 表示它自己没有变化，但必须重新取得一些 Service。`causes` 逐个列出它们的 `contract`、以前的 `previousProvider` 和以后的 `provider`。两者相同时，是这个提供者要重新启动，它在 `changes` 中的那一项说明原因。

`host.apply` 停止受影响的插件，再按新的声明启动，其他插件一直运行。Host 停止时，`apply` 只保存声明，下次 `start` 才启动。

Plan 只能由产生它的 Host 执行。期间有其他提交时以 `PLAN_STALE` 拒绝，重新规划即可。

## 一次一个命令

`apply`、`start` 和 `stop` 是命令，Host 同时只执行一个，不会排队。已有命令在执行，或者要停止的插件正在被[借用](./application-code.md#borrow)时，新命令以 `HOST_BUSY` 拒绝，什么都不会改变。

## 失败与取消 {#execution}

启动失败时，Host 停止这次启动的插件，按原来的声明重新启动受影响的插件。命令以 `TRANSITION_FAILED` 拒绝，`cause` 是原始错误，`details.failures` 列出每个失败来自哪个 Installation。没有新的提交，所以同一个 Plan 可以再次执行。

`plan`、`apply` 和 `start` 接受一个 `AbortSignal`。提交之前中止都有效，Host 没有运行时也一样。中止后同样恢复原状，命令以中止的原因拒绝。

恢复只涉及插件。它们已经发出的请求或写入的文件不会撤回。

## 停止 {#stop}

`host.stop()` 先停止使用者，再停止提供者，等到全部工作结束、资源关闭。它没有期限，因为超时不能说明资源已经释放。需要限制等待时间时，由应用决定等多久：

```ts
import { waitForResult } from "dougong";

try {
  await waitForResult(AbortSignal.timeout(5000), () => host.stop());
} catch (error) {
  console.error(error, host.inspect());
}
```

超时后停止仍在继续，`host.inspect()` 说明它在等待什么。

启动过程中不能调用 `stop`。中止传给 `start` 的 `signal`，再等 `start` 结束。插件不要在自己的工作中等待会停止它的命令，例如替换它自己的 `apply`，因为命令正在等待这项工作。

## 隔离 {#quarantine}

清理失败，或者原来的插件无法重新启动时，Host 不能回到正常状态，因此进入隔离。命令以 `HOST_QUARANTINED` 拒绝，其余插件随后全部停止，之后的 `plan`、`apply` 和 `start` 都以同样的错误拒绝。

- `host.stop()` 等到能停止的插件都停止。这期间的失败交给 `onError`。
- `host.inspect()` 列出没能释放的部分，以及它们仍在使用的提供者。

隔离不能解除。记录错误后重新启动页面、Worker 或进程。如果要在同一个环境中创建新的 Host，先确认残留的资源不会与它冲突。
