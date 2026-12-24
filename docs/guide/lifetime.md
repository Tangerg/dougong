# 生命周期与资源

插件每次运行都有一个 Lifetime。插件把打开的资源和进行中的工作交给它，停止时由它收尾。

```ts
const feed = definePlugin({
  name: "feed",
  async setup({ lifetime, logger }) {
    const socket = await connect("wss://example.com", lifetime.signal);
    lifetime.defer(() => socket.close());
    lifetime.spawn(async (signal) => {
      for await (const message of socket.messages(signal)) logger.info(message);
    });
  },
});
```

| 成员 | 作用 |
| --- | --- |
| `signal` | 停止时中止，可以传给 `fetch` 等能取消的操作 |
| `defer(cleanup)` | 登记清理函数，可以是异步函数 |
| `track(work)` | 运行 `work(signal)`，返回它的结果。停止时等它结束，失败交给调用者 |
| `spawn(task)` | 在后台运行 `task(signal)`，返回停止它的函数。失败交给 Host 的 `onError` |
| `child(label)` | 创建子 Lifetime，可以用 `dispose()` 提前结束 |

`spawn` 返回的函数、`ChildLifetime`、监听的取消函数和 `Contribution` 可以重复调用，所以结束之后仍引用它们结束的东西。用完后不要继续保存它们。

## 停止的顺序

1. 中止 `signal`，同时结束所有子 Lifetime。
2. 等待 `setup`、`track` 和 `spawn` 中的工作结束，正在运行的监听和借用也一样。
3. 按登记的相反顺序执行清理函数，前一个结束后才执行下一个。

JavaScript 无法强行终止正在运行的代码，所以工作要观察 `signal`。不观察的工作会让停止一直等待，见[停止](./transactions.md#stop)。

工作和清理函数不要等待自己所在的 Lifetime 结束，否则两者一直互相等待。例如，监听要关闭它登记时传入的子 Lifetime，就调用 `lifetime.spawn(() => child.dispose())`，不要自己 `await child.dispose()`。

停止开始后不能再建立子 Lifetime 或启动新的工作，否则抛出 `LIFETIME_DISPOSED`。`defer` 在最后一个清理函数结束之前仍然可用，这样正在结束的工作能交出刚刚得到的资源。

## 清理失败

一个清理函数失败不影响其余的清理函数。子 Lifetime 没能释放全部资源时，父 Lifetime 保留自己的资源，因为它们可能还在被使用。失败的清理不会重试，停止这个插件的命令会以[隔离](./transactions.md#quarantine)结束。

## 随值重建资源 {#observe}

```ts
import { observe } from "dougong";

observe(lifetime, endpoint, (url, current) => {
  const connection = connect(url);
  current.defer(() => connection.close());
});
```

`observe` 为来源的每个值创建一个子 Lifetime。值变化后，先结束旧值的子 Lifetime，再用最新的值调用回调，期间出现过的其他值被跳过。

来源可以是任何 [`Readable`](./reactive.md#readable)，例如 signal、扩展点视图或 `host.diagnostics`。返回的函数结束观察。来源或回调抛出错误时观察也会结束：第一次调用的错误直接抛出，之后的错误交给 `onError`。

## 取消 {#cancellation}

所有取消都使用标准的 `AbortSignal`。两个函数处理常见的情况：

- `waitForResult(signal, start)` 运行 `start(signal)` 并等待结果。中止只结束等待，工作本身要观察 `signal` 才会停止。
- `isCancellationReason(signal, error)` 判断错误是否来自这次中止，用来区分取消与真正的失败。
