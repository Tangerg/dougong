# 外部插件交付

Platform 组合 Dougong 的公开 API，负责发行事实、选择意图、加载、准入与激活。Catalog 拥有不可变 Artifact；Registration 拥有选择。实际执行来源直接读取 Core Installation 的 `origin`。

Manifest 的 `dependencies` 使用普通对象，以 Registration 名称为键、semver 范围为值，例如 `{ formatter: "^1.0.0" }`。省略该字段表示没有依赖。

```ts
import { asyncDisposeSymbol } from "dougong";
import { createPlatform, memoryLoader, allowPermissions } from "@dougongjs/platform";

const platform = createPlatform({
  id: "editor-plugins",
  host,
  apiVersion: "1.0.0",
  load: memoryLoader([["formatter-module", formatter]]),
  authorize: allowPermissions(["workspace:read"]),
});
const artifact = platform.catalog.add({
  revision: "formatter-content-1",
  manifest: {
    name: formatter.name,
    version: "1.0.0",
    permissions: ["workspace:read"],
    activation: ["command:format"],
  },
  reference: "formatter-module",
});
const [registration] = await platform.select([artifact]);
const preview = platform.preview([registration]);
await platform.activate("command:format");
await platform[asyncDisposeSymbol]();
```

预览只检查声明数据；准入、模块验证、配置验证和 Core 绑定检查在激活时执行。查看 Catalog、选择或预览不会执行插件代码。懒激活之前没有可执行 placeholder；应用根据 Manifest 展示可发现信息，触发激活后才借用真实能力。

授权有两个精确边界：模块求值之前的 `load`，以及 Core 规划完成、向 Core 提交计划之前的 `activate`。自定义 `Authorizer` 接收 Artifact 身份、操作与 AbortSignal。等待加载授权或模块加载时，如果目标 Group 被删除或 Host 进入隔离，Platform 会立即结束等待，并取消传给适配器的信号；无关的 Host 提交不影响加载。一次激活会并发加载它的所有 Artifact，再并发授权它们的 `activate` 请求，耗时取决于最慢的一个而不是总和；第一个失败会结束其余等待，并成为这次激活的错误。取消激活也会结束对加载器、配置验证器或授权器的等待，即使它们不配合取消。一旦进入 `host.apply`，调用方收到的就是 Core 的实际结果。

更新先添加新 Artifact，再 select；选择意图可以领先于实际执行。即便 Installation 和 revision 相同，原生 Core 变更也可能改写已提交的 Manifest。下次激活会先纠正不一致，而不会把尚未安装的版本当作已满足依赖。通过 `selectedArtifact` 与 `activeOrigin` 显式表达这种差异，不复制“已激活 Manifest”。

```ts
const [selected] = await platform.select([nextArtifact]);
await platform.activate([selected, another], { remove: [obsolete] });
```

应用可以通过 `platform.registrations()` 核对当前选择，不需要自行维护另一份“名称 → 句柄”注册表。诊断用于渲染状态，当前句柄列表用于明确命令目标。

`platform.catalog.list()` 和 `platform.registrations()` 分别返回冻结的成员列表。成员不变时，重复读取返回同一个数组。重新选择同名 Artifact 会更新原 Registration 的目标，保留的句柄也会反映新选择。需要历史状态时请保存诊断快照。

将一组关联目标作为一次 `select([firstArtifact, secondArtifact])` 请求提交。Platform 在改变选择前验证整个集合，并按输入顺序返回 Registration；外来、已撤回或同名的 Artifact 会使整组拒绝。订阅回调和取消回调只能看到完整的新选择。空数组不改变选择，未列出的 Registration 也不会被隐式移除。

同次增、改、删编译成一笔 Core Plan。只移除时不传激活目标：`platform.activate([], { remove: [obsolete] })`。Catalog 删除只忘记发现记录，不隐式删除已经选择或运行的能力。

独立 Host 是装配边界；同一 realm 的 importPlugin 不是权限沙箱。需要不可信代码执行时，另外设计进程、Worker 或 WASM 执行器及其权限、通信和终止协议。

## 在发行声明中捕获模块定位值

内置 `importPlugin` 只接收字符串模块定位值，也会在运行时拒绝 `URL` 对象。创建 Artifact 时读取 `url.href`，不要把可变 URL 留到异步准入之后再转换：

```ts
import { createPlatform, importPlugin } from "@dougongjs/platform";

const importedPlugins = createPlatform({
  id: "imported-plugins",
  host,
  apiVersion: "1.0.0",
  load: importPlugin,
});
const artifact = importedPlugins.catalog.add({
  revision: "formatter-content-1",
  manifest: { name: "formatter", version: "1.0.0" },
  reference: new URL("./formatter.js", import.meta.url).href,
});
```

修改原 URL 不会改变已捕获的字符串。需要改变加载目标时，添加新的 Artifact 修订，再选择并激活它。模块缓存仍遵循原生 import；新的 Artifact 修订不会自动清除同一模块定位值的缓存。

通用 `Loader<Reference>` 仍允许以对象身份表示不透明引用。Platform 保留这种身份，不会深克隆或猜测引用含义；引用如何稳定地指向某个发行物，由对应 Loader 定义。内置 importPlugin 的字符串契约不改变这些 Loader 的引用模型。

## 从动作声明派生激活

命令的 ID 与标题归应用的 `ActionDeclaration` 数据所有。示例 08 和 10 从同一声明生成可发现元数据、Contribution 的身份和 `actions.map(actionActivation)` 激活列表；实际 handler 只在 setup 中组合进入贡献。触发器也调用 `actionActivation(action)`，不再维护手写的重复事件字符串。

固定的 startup 策略、权限请求和版本范围属于独立交付事实，仍需显式声明。不要从 TypeScript 接口猜测未知运行协议。
