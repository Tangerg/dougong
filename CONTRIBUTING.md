# 参与开发

```sh
pnpm install
pnpm test:watch    # 边改边测
pnpm check         # CI 运行的全部检查，推送前执行
pnpm examples
pnpm docs:dev
```

使用根 `package.json` 中 `engines` 要求的 Node.js 和 `packageManager` 固定的 pnpm。编码约束见 [AGENTS.md](./AGENTS.md) 和 [PROJECT_RULES.md](./PROJECT_RULES.md)。

## 代码结构

| 目录 | 职责 |
| --- | --- |
| `packages/reactive` | 可以观察的值，没有依赖 |
| `packages/dougong/src/contracts.ts`、`errors.ts`、`data.ts` | Contract、错误和对外部数据的复制，其他目录的基础 |
| `packages/dougong/src/lifetime` | 工作与资源的归属、随值重建、取消 |
| `packages/dougong/src/plugin` | 插件声明，以及 `setup` 得到什么 |
| `packages/dougong/src/composition` | 编辑、依赖图和规划，只计算，不执行 |
| `packages/dougong/src/execution` | Engine 执行命令并提交，Instance、事件和贡献 |
| `packages/platform/src` | 外部插件的选择、授权、加载和交付。其中 `delivery.ts` 只计算 |
| `shared/test-support` | 测试共用的函数 |
| `tooling` | 构建、检查和发布 |

表中靠后的目录可以使用靠前的，反过来不行。包之间只使用对方公开的入口。`.oxlintrc.json` 检查这些方向和循环导入。

### 一次 `host.apply` 的过程

1. 确认 Plan 来自这个 Host 和当前的 `revision`，要停止的 Instance 没有被借用。
2. 记下进行中的命令。从这时起，其他代码不能再使用受影响的 Instance。
3. 先停止使用者，再停止提供者，等它们释放全部资源。
4. 每个 `setup` 在自己的提供者就绪后开始。
5. 全部成功后写入一次新状态，新的 Service、监听和贡献同时可见。在此之前都可以取消。
6. 有失败或取消时，停止刚启动的 Instance，用原来的声明重新启动。连这也做不到，就隔离 Host。

## 测试

- 从公开入口驱动真实的实现，断言使用者看得到的结果：返回值、状态、错误、资源是否释放。不断言私有方法的调用。
- 留下一项测试，要说得清它失败时谁会受到影响。同一个问题只留最清楚的一项。
- 修复缺陷时，先让新测试在旧代码上失败。
- 用 Promise 和回调推进时序，不等待固定的时间。
- 编辑、依赖、失败和借用的各种组合由[随机变更测试](./packages/dougong/test/random-changes.test.ts)覆盖。它让真实的 Host 和一个简单的模型执行同样的操作，每一步都对照，失败时给出种子。改变行为时先更新模型。
- 泄漏用 `expectCollected` 检查：保留应用可以保留的对象，确认其余对象能被回收。
- 覆盖率低于 `vitest.config.ts` 中的下限时，`pnpm test` 失败。

## 检查

`pnpm check` 依次运行类型检查、lint、格式、测试、未使用代码、文档、构建与示例、发行包和站点。其中：

- `check:docs` 核对两种语言的参考页提到每个导出，并且恰好列出现有的错误码。
- `examples` 构建后逐个运行示例，输出必须与文件末尾的注释一致。
- `check:consumer` 把打包结果安装到空项目，用三种编译配置检查类型并运行，再在没有 `Symbol.dispose` 的环境中运行一次。后者对应 WebKit。
- `docs:build` 检查链接，并要求导航列出每一页。

## 发布

1. 在干净且与 `origin/main` 一致的 `main` 上运行 `pnpm release <version>`。脚本执行全部检查，更新各包的版本，提交、打标签并推送。
2. 标签触发 [Release 工作流](./.github/workflows/release.yml)，通过 npm trusted publishing 发布。正式版进入 `latest`，`1.0.0-beta.1` 这样的版本进入 `beta`。中途失败时重新运行工作流，已经发布的包会跳过。
