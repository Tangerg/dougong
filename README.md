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

五个公开入口都可在纯 ES2024 环境运行。类型检查使用 `ES2024` 和 `ESNext.Disposable`，无需 DOM 或 Node 类型。取消由库提供，原生 I/O、计时与日志由应用接入。

支持的运行与开发环境包括 Node.js `^24.22.0 || >=26.10.0`, Chrome ≥ 119, Edge ≥ 119, Firefox ≥ 124, Safari ≥ 17.4。使用仓库固定的 pnpm。发行包为 ESM。

[文档](https://tangerg.github.io/dougong/) · [架构](./docs/reference/architecture.md) · [示例](./docs/examples.md) · [协作约束](./AGENTS.md) · [工程架构地图](./engineering/architecture-map.md)

MIT License。
