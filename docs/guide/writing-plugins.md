# 编写插件

`definePlugin` 接受 `name`、可选的 Standard Schema `configuration`、`requires`、`provides` 与 `setup(context, configuration)`。`setup` 的返回值必须与 `provides` 一一对应。

```ts
import { definePlugin } from "dougong";
import { event, extensionPoint } from "dougong/contracts";

const COMMANDS = extensionPoint<{ title: string; run(): Promise<string> }>("editor/commands");
const SAVED = event<{ file: string }>("editor/saved");

const editor = definePlugin({
  name: "editor.main",
  requires: { storage: STORAGE, commands: COMMANDS },
  setup({ dependencies, lifetime, events, contributions }) {
    const session = lifetime.child("session");
    session.defer(() => closeSession());
    events.on(SAVED, ({ file }) => markSaved(file));
    contributions.add(COMMANDS, "save", {
      title: "Save",
      run: () => dependencies.storage.save(),
    });
  },
});
```

## 声明

`requires` 与 `provides` 是依赖和提供项的唯一来源，setup 的参数注解和返回值不能补出未声明的契约。别名必须是确定的字符串键。Promise 协议保留了 `then`，不能把它用作 `provides` 的别名。可选 Service 写成 `requires: { cache: optional(CACHE) }`，未绑定时 `context.dependencies.cache` 为 `undefined`。

把 `definePlugin` 的返回值交给 `change.install` 或 `change.replace`。展开对象会失去已捕获声明的身份，改名时写 `definePlugin({ ...plugin, name: "renamed" })`。需要在多个实现之间动态选择时，先定义完整的 Plugin，再在 Plugin 之间选择，不要把分别选择的 `provides` 与 `setup` 拼在一起。

## 配置 {#configuration}

没有 schema 时，安装输入原样传给 `setup`，只声明一个配置类型，例如 `definePlugin<{ port: number }>(...)`。输入与输出不同（例如字符串转数字）时，由 Standard Schema 完成转换。输入类型决定安装时的配置，输出类型决定 `setup` 的第二个参数。

验证器成功时返回 `{ value }`，失败时返回 `{ issues }`。`issues` 必须是数组，即使为空也表示校验失败。每项都要有字符串 `message`，可选的 `path` 是由属性键或 `{ key }` 对象组成的数组。结果或任一问题项违反协议时，规划以 `TypeError` 拒绝。

配置接受普通对象、稠密数组、字符串、有限数字、布尔值与 null。捕获时只读取对象自有的可枚举字符串字段，每个字段读取一次，省略值为 `undefined` 的字段，最后冻结结果。类实例（包括 Map、Date）、函数、symbol 值、循环引用、稀疏数组和数组中的 `undefined` 都会被拒绝。

`captureConfiguration` 复用同一份 Core 已捕获的配置子树。`dougong/advanced` 的 `capturePlainRecord` 和 `captureDataArray` 产生的浅拷贝，只有在每个成员都是配置基本值或已捕获的配置时才可复用。应用自行冻结的输入仍会重新读取。

资源由 Lifetime 持有。捕获安装输入和 schema 输出时，若对象或数组带有 `Symbol.dispose` 或 `Symbol.asyncDispose` 键，就会被拒绝，不会读取或调用释放方法。schema 只在规划时执行一次，启动、重启和回滚都使用已验证的输出。`setup` 拿到的是深只读视图。

## 资源、事件与贡献

运行资源在获取时交给 Lifetime：标准资源用 `lifetime.use`，释放函数用 `lifetime.defer`，异步创建用 `lifetime.acquire`。详见[生命周期与资源](./lifetime.md)。

监听与贡献默认属于当前 Instance，也可以传入子 Lifetime，例如 `events.on(SAVED, listener, session)`；关闭该子树会撤回它们。候选 Instance 登记的监听和贡献在整笔执行提交后才对外可见，候选 setup 中调用 `events.emit` 会以 `EVENT_BEFORE_COMMIT` 失败。

`events.emit` 跳过已封闭所有者的监听器，等待所有被调用的监听器结束，并汇总它们的错误。每次调用都借用监听器的所有者。需要独立于这次广播运行的工作，用 `lifetime.spawn` 交给 Task。

## 向文档与代理公开声明

```ts
const description = describePlugin(plugin);
const serialized = JSON.stringify(description);
```

`describePlugin` 从 `requires` 与 `provides` 提取别名和契约身份，支持 Standard JSON Schema 的配置可以导出输入与输出 schema；描述不调用验证器，也不运行插件。示例 05 展示了只有验证器的配置为何显示 `unavailable`。
