# 外部插件交付

Platform 组合 Dougong 的公开 API，负责发行物的发现、选择、加载、准入与激活。Catalog 拥有不可变的 Artifact，Registration 拥有选择，实际运行的来源直接读取 Core Installation 的 `origin`。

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

Manifest 的 `dependencies` 以 Registration 名称为键、semver 范围为值，例如 `{ formatter: "^1.0.0" }`。

## 预览与激活

查看 Catalog、选择和预览都不执行插件代码。`preview` 只检查声明数据中的发行依赖；准入、模块验证、配置验证与 Core 绑定都在激活时执行。懒激活之前没有可执行的占位，应用根据 Manifest 展示可发现的信息。

授权发生在两个边界：模块求值之前的 `load`，以及 Core 规划完成、提交之前的 `activate`。一次激活并发加载全部 Artifact，再并发授权，第一个失败结束其余等待。需要逐个询问用户的 Authorizer 应自行串行化。取消激活会结束对加载器、验证器和授权器的等待；进入 `host.apply` 后，调用方收到的是 Core 的实际结果。

## 更新与移除

更新时添加新的 Artifact 修订再选择它。选择可以领先于执行：`registration.selectedArtifact` 是选择，`registration.snapshot?.activeOrigin` 是 Core 实际提交的来源，替换失败时两者可能不同。

```ts
const [selected] = await platform.select([nextArtifact]);
await platform.activate([selected, another], { remove: [obsolete] });
```

关联的目标放在一次 `select([first, second])` 中提交，Platform 先验证整组再改变选择。同一次的增、改、删编译成一笔 Core Plan；只移除时写 `platform.activate([], { remove: [obsolete] })`。从 Catalog 撤回 Artifact 只影响发现，不会移除已选择或运行的能力。`platform.registrations()` 列出当前句柄，应用无需另建名称到句柄的映射。

## 加载 ES 模块

内置 `importPlugin` 只接受字符串模块定位值。创建 Artifact 时读取 `url.href`，要改变加载目标就添加新的修订：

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

模块缓存仍遵循原生 import。同一 realm 中的 `importPlugin` 不是权限沙箱；运行不可信代码需要进程、Worker 或 Wasm 执行器及其通信与终止协议。

## 从动作声明派生激活

示例 08 和 10 由应用的 `ActionDeclaration` 数据同时生成可发现元数据、贡献身份和 `actions.map(actionActivation)` 激活列表，触发器也调用 `actionActivation(action)`，不再手写重复的事件字符串。startup 策略、权限和版本范围是独立的交付事实，仍需显式声明。
