# 加载外部插件

`@dougongjs/platform` 安装不随应用打包的插件。应用选择每个插件的版本，Platform 在需要时授权、加载并安装到 Host。

```sh
npm install @dougongjs/platform @dougongjs/reactive
```

```ts
import { allowPermissions, createPlatform, importPlugin } from "@dougongjs/platform";

const platform = createPlatform({
  id: "extensions",
  host,
  apiVersion: "1.2.0",
  load: importPlugin,
  authorize: allowPermissions("files:write"),
});

platform.select({
  revision: "sha256-4f1c9a",
  manifest: {
    name: "exporter",
    version: "1.0.0",
    activation: ["command:export"],
    permissions: ["files:write"],
  },
  reference: "https://plugins.example/exporter-1.0.0.js",
});
await platform.deliver({ event: "command:export" });
```

`createPlatform(options)` 的 `PlatformOptions`：

| 选项 | 含义 |
| --- | --- |
| `id` | Platform 的名称。它安装的 Installation id 是 `id/插件名` |
| `host` | 安装到哪个 Host |
| `apiVersion` | 应用提供给插件的 API 版本 |
| `load(reference)` | `Loader`，返回插件声明。`importPlugin` 导入 ES 模块的默认导出 |
| `authorize(artifact)` | `Authorizer`，拒绝时抛出错误。省略时，需要任何权限的插件都被拒绝 |
| `configure(artifact)` | 安装或更新时给插件的配置 |

## Artifact

一个 `Artifact` 是插件的一次构建，包含三部分：

- `revision` 区分同名的构建。内容变了就要换，通常使用内容的哈希。
- `manifest` 是加载前就能读取的说明，通常是模块旁的 JSON 文件。
- `reference` 是 `load` 找到模块所需的内容，例如 URL。

| `Manifest` 字段 | 省略时 | 含义 |
| --- | --- | --- |
| `name`、`version` | 必填 | 插件名和语义化版本 |
| `apiVersion` | `"*"` | 适用的应用 API 版本范围 |
| `activation` | `["startup"]` | 哪些事件需要它 |
| `permissions` | `[]` | 需要的权限 |
| `dependencies` | `{}` | 需要一起安装的插件及其版本范围 |

版本范围也包含其中的预发布版本：`^1.0.0` 包含 `1.1.0-beta.1`，不包含 `2.0.0-beta.1`。

`select` 接受 `ArtifactInput`，用 `defineManifest` 检查并复制 `ManifestInput`，补全省略的字段。构建工具可以提前调用 `defineManifest`。

## 选择与交付

`platform.select(...artifacts)` 决定以后安装哪个构建，每个名称一个，一次给出两个会抛出 `TypeError`。它只检查 Manifest 和 API 版本，不执行插件代码，也不改变 Host。`platform.deselect(...names)` 取消选择。

`platform.deliver(delivery, signal?)` 让 Host 符合 `Delivery` 的描述：

| 字段 | 交付之后 |
| --- | --- |
| `event` | 激活列表中有这个事件的插件都已安装 |
| `install` | 这些插件都已安装 |
| `remove` | 这些插件都没有安装，优先于前两项 |

需要安装的插件连同依赖，都更新到选择的构建。已经符合时什么都不做，所以每次触发事件时直接调用即可。

- **更新**：`select` 新的构建，在合适的时候 `deliver({ install: [name] })`。
- **卸载**：`deselect(name)`，再 `deliver({ remove: [name] })`。
- **预览**：`platform.preview(delivery)` 返回 `DeliveryPreview`，其中 `changes` 是将要发生的 `DeliveryChange`，`problems` 是无法满足的依赖 `DependencyProblem`。

## 失败

一次交付只有一次提交，要么全部生效，要么不变。授权或加载失败时以 `ARTIFACT_UNAVAILABLE` 拒绝，`details.failures` 列出每个失败的插件。如果一个插件失败不应该影响其他插件，就逐个交付：

```ts
const { changes } = platform.preview({ event: "startup" });
await Promise.allSettled(changes.map(({ name }) => platform.deliver({ install: [name] })));
```

- 一个 Artifact 只授权和加载一次。失败的在下次交付时重试。
- 几次交付同时加载，先加载完的先提交。需要固定的先后时，等前一次结束再开始下一次。
- 应用自己的命令恰好在提交时执行，后来的一方以 `HOST_BUSY` 或 `PLAN_STALE` 拒绝。
- `signal` 可以结束加载和等待。提交开始后，Host [恢复原状](./transactions.md#execution)。
- 插件的 `setup` 不能等待交付，因为提交正在等待这个 `setup`。

## 按影响审批 {#approval}

`authorize` 在加载之前决定一个构建能否使用。要根据一次交付的影响决定，就给 Platform 一个先审批再提交的 `host`：

```ts
const platform = createPlatform({
  ...options,
  host: {
    ...host,
    async apply(plan, signal) {
      await approve(plan.changes, signal);
      await host.apply(plan, signal);
    },
  },
});
```

`plan.changes` 也包含[连带重启](./transactions.md)的插件。每一项的 `previousOrigin` 和 `origin` 说明变更前后的来源。Platform 安装的插件，来源是 `ArtifactOrigin`，其中的 `revision` 和 `manifest` 就是这次要安装的构建。`platform.diagnostics` 中的 `selected` 是以后要安装的选择，审批期间可能已经改变，不要用它代替。

`signal` 在交付取消时中止。`approve` 抛出错误时什么都不改变，再次交付不会重新加载。等待审批期间 Host 有其他提交时，交付以 `PLAN_STALE` 拒绝，再次交付会重新审批。

## 状态与配置

`platform.diagnostics` 是一个 [`Readable`](./reactive.md#readable)，每个已选择或已安装的插件对应一个 `PluginSnapshot`：`name`、`installation`、`selected` 和 `installed`。`installed` 是 Host 中的 `ArtifactOrigin`，包含已安装的 `revision` 和 `manifest`。运行状态和失败用 `installation` 在 `host.diagnostics` 中查找。

`configure` 选项只在安装和更新时调用。之后修改设置使用 Core 的编辑：`host.plan([configure("extensions/exporter", settings)])`。

## 权限不是沙箱

授权发生在加载之前，`allowPermissions` 拒绝没有列出的权限。模块一旦加载，就拥有与应用相同的能力。不受信任的代码要放进[真正的隔离边界](./concepts.md#边界)。
