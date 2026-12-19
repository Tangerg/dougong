# Dougong

简体中文 · [English](./README.en.md)

TypeScript 插件装配内核：不可变计划、原子发布、结构化资源生命周期和可解释诊断。

从[快速开始](./docs/guide/getting-started.md)运行第一个插件。已有应用可查阅[升级指南](./docs/guide/upgrading.md)。

## 包

| Package | Responsibility |
| --- | --- |
| `dougong/contracts` | 只声明契约，支持纯 ES2022 环境 |
| `dougong` | 插件声明、执行计划、Host 与资源生命周期 |
| `dougong/advanced` | Public composition primitives for downstream adapters |
| `@dougongjs/platform` | Artifact catalog, selection, admission and activation |
| `@dougongjs/reactive` | Independent signals, Readable bridge and owned observation |

内核只有一条变更路径：`host.change()` → `host.plan(change)` → `host.apply(plan)`；start、stop 复用相同执行模型。服务和可执行贡献在调用期间借用，标准资源归 Lifetime 所有。清理失败保留消费者及其依赖，继续释放独立分支，并使整个 Host 终止可用性。隔离没有原地恢复入口；替换 Host 之前必须处理旧执行边界和外部资源，见[隔离后的应用处理](./docs/guide/transactions.md#quarantine)。

## 开发

```sh
pnpm install
pnpm check
pnpm examples
pnpm docs:dev
```

执行入口需要 `Promise.withResolvers`、`Symbol.dispose` 和 `Symbol.asyncDispose`。类型检查使用 `ES2024` 和 `ESNext.Disposable`，无需 DOM 或 Node 类型。取消由库提供，原生 I/O、计时与日志由应用接入。

请使用[支持的 Node.js 版本](./engineering/runtimes.md)和仓库固定的 pnpm。发行包采用 ESM。浏览器编译目标与执行所需的标准 API 见[运行环境](./docs/guide/getting-started.md#运行环境)。

[文档](https://tangerg.github.io/dougong/) · [架构](./docs/reference/architecture.md) · [示例](./docs/examples.md) · [协作约束](./AGENTS.md) · [工程架构地图](./engineering/architecture-map.md)

MIT License。
