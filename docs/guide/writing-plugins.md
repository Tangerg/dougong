# 编写插件

```ts
import { definePlugin } from "dougong";
import { event, extensionPoint, service } from "dougong/contracts";

interface Storage {
  save(file: string): Promise<void>;
}
const Storage = service<Storage>("editor/storage");
const Commands = extensionPoint<{ title: string; run(): Promise<void> }>("editor/commands");
const Saved = event<{ file: string }>("editor/saved");

const editor = definePlugin({
  name: "editor",
  requires: { storage: Storage },
  setup({ dependencies, contributions, events, lifetime }) {
    const window = openWindow();
    lifetime.defer(() => window.close());
    contributions.add(Commands, "save", {
      title: "Save",
      async run() {
        await dependencies.storage.save(window.file);
        await events.emit(Saved, { file: window.file });
      },
    });
  },
});
```

`definePlugin` 原样返回声明，只帮助 TypeScript 推断类型。它包含：

| 字段 | 含义 |
| --- | --- |
| `name` | 出现在诊断和日志中的名称 |
| `requires` | 需要的 Service 和扩展点。键是 `dependencies` 中的名称 |
| `provides` | 提供的 Service。`setup` 必须返回同名的值 |
| `configuration` | 可选的配置 schema |
| `setup(context, configuration)` | 启动插件，可以是异步函数 |

`install` 和 `replace` 记下声明当时的内容，之后修改传入的对象没有作用。

## Contract

Contract 由种类和 id 确定。两个模块各自用同一个 id 创建，得到的是同一个 Contract，所以 id 要带上应用或模块的前缀。Contract 可以与它的类型同名，一次导入两者。

- `service<T>(id)`：必须有提供者，否则变更被拒绝。
- `optional(service)`：没有提供者时得到 `undefined`，提供者出现或消失时插件重启。
- `extensionPoint<T>(id)`：得到一个[视图](#contributions)。
- `event<T>(id)`：不需要写进 `requires`。

## 配置 {#configuration}

配置是数据。没有 schema 时，给 `setup` 的第二个参数标注类型即可。有 schema 时，任何实现 [Standard Schema](https://standardschema.dev) 的库都可以使用，例如 Zod：

```ts
const cache = definePlugin({
  name: "cache",
  configuration: z.object({ capacity: z.number().int().positive().default(64) }),
  setup(_context, { capacity }) {},
});
```

- schema 在 `host.plan` 时验证并转换配置，不合格时整个变更被拒绝，运行中的插件不受影响。
- 每次启动得到自己的一份配置，修改它不影响下一次启动。
- 复制使用 `structuredClone`。可以使用基本值（`symbol` 除外）、数组、对象、`Map`、`Set`、日期、正则表达式、错误和二进制数据。类的实例复制后是普通对象。
- 其他的值，例如函数、共享内存和 `Blob`，会抛出 `DataCloneError`。把它们作为 Service 传递。

## 扩展点 {#contributions}

`contributions.add(point, key, value)` 添加一个条目，返回的对象可以 `update(value)` 或 `remove()`。同一个 Installation 在一个扩展点中的 `key` 不能重复。启动成功后条目才对外可见，插件停止时自动消失。

需要扩展点的插件得到一个视图：

```ts
const palette = definePlugin({
  name: "palette",
  requires: { commands: Commands },
  setup({ dependencies: { commands } }) {
    commands.subscribe(() => render(commands.get().map(({ value }) => value.title)));
  },
});
```

- `get()` 返回当前的条目，每项包含 `installation`、`key` 和 `value`，按安装顺序排列。条目没有变化时返回同一个数组。
- `subscribe(listener)` 在条目变化后调用，插件停止时自动取消。
- `use(entry, callback)` 执行贡献的代码，见[借用](./application-code.md#borrow)。

直接读取 `value` 适合显示。执行其中的函数时用 `use`，这样贡献它的插件不会中途停止。

## 事件 {#events}

`events.on(event, listener)` 登记监听，返回取消函数。启动成功后才开始接收，插件停止时自动取消。

`events.emit(event, payload)` 按安装顺序调用所有监听者，等它们全部结束。有监听者失败时以 `AggregateError` 拒绝，其他监听者不受影响。插件启动成功之前不能发出事件，否则得到 `INSTANCE_NOT_RUNNING`。

监听和贡献属于登记它们的插件，随它结束。最后一个参数可以传入一个[子 Lifetime](./lifetime.md)，让它们提前结束。

## 日志与元数据

`logger` 有 `debug`、`info`、`warn`、`error` 四个方法，写给 `createHost` 的 `log` 选项。`metadata` 包含 `hostName`、`installationId`、`pluginName` 和 `generation`，其中 `generation` 区分同一个 Installation 的各次运行。
