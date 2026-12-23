# 在应用中使用

```ts
import { createHost, install } from "dougong";

const host = createHost({
  name: "editor",
  log: ({ level, message, details }) => console[level](message, ...details),
  onError: ({ installation, error }) => report(installation, error),
});
await host.apply(await host.plan([install("storage", { plugin: storage })]));
await host.start();
```

`log` 接收插件写入 `logger` 的内容。`onError` 接收没有调用者在等待的失败，例如后台任务抛出的错误。没有提供 `onError` 时，这些错误成为未处理的 Promise 拒绝。

## 借用 {#borrow}

```ts
const title = host.use(Settings, (settings) => settings.title);
const results = await host.use(Search, (search) => search.query("dougong"));
```

`host.use` 把 Service 交给回调，返回回调的结果。回调返回 Promise 或其他可以等待的对象时，得到的是它的 Promise，借用持续到它结束。借用期间，会停止提供者的变更以 [`HOST_BUSY`](../reference/errors.md) 拒绝。

不要把 Service 留到回调之外，提供者可能随时被替换。Service 不可用时抛出 `SERVICE_UNAVAILABLE`；用 `optional(Search)` 借用时，运行中的 Host 没有提供者会传入 `undefined`。

## 扩展点

```ts
const commands = host.contributions(Commands);
const [first] = commands.get();
if (first) await commands.use(first, (command) => command.run());
```

`host.contributions` 返回与[插件得到的](./writing-plugins.md#contributions)相同的视图。它一直有效，Host 停止时为空，重新启动后又有内容。`use` 按 `installation` 和 `key` 找到条目，使用它此刻的值，条目已经不在时抛出 `CONTRIBUTION_UNAVAILABLE`。

视图、诊断和 signal 都是同样的 [`Readable`](./reactive.md#readable)，可以直接交给 React：

```tsx
const commands = host.contributions(Commands);

function Menu() {
  const entries = useSyncExternalStore(commands.subscribe, commands.get);
  return entries.map(({ installation, key, value }) => (
    <button key={`${installation}/${key}`}>{value.title}</button>
  ));
}
```

`get()` 在内容不变时返回同一个对象。没有订阅时，视图只保留最近一次返回的内容，直到下一次读取。

## 诊断 {#diagnostics}

`host.diagnostics` 说明 Host 的状态、版本、安装了什么、Service 由谁提供，以及上一个命令出了什么错。

`host.inspect()` 列出仍持有资源的 Instance，包括正在启动和停止的。每一项是一棵 Lifetime 树，说明还有多少工作没有结束、多少资源没有关闭。停止或变更迟迟不结束时，用它找到原因，见[示例 07](https://github.com/Tangerg/dougong/blob/main/examples/src/07-diagnostics.ts)。
