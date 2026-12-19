# 仓库检查与发布

提交前运行 `pnpm check`。它会依次检查生成文件、类型、lint、格式、测试与覆盖率、未使用代码和架构约束，随后核对参考文档，构建发行包并验证打包消费者，最后构建文档站点。示例随测试一起运行。CI 完整运行一次 `pnpm check`，并在每条 Node 发行线的最低支持版本上运行测试。

## 架构规则

`pnpm check:architecture` 读取 TypeScript 模块图并检查：

- 没有模块循环。
- 包和职责目录只沿[检查脚本](https://github.com/Tangerg/dougong/blob/main/tooling/architecture/check-architecture.mjs)中声明的方向依赖，生产源码不依赖测试或工具。
- 跨包导入只经过包清单中的公开入口，入口只包含具名再导出。契约声明只能由 `dougong/contracts` 公开。Reactive 没有外部依赖。
- 只有执行层和既有 Lifetime 创建 Lifetime 根。固定 Contract ID 只有一个定义位置。

机械性的源码规则由 [oxlint 配置](https://github.com/Tangerg/dougong/blob/main/.oxlintrc.json)执行：全库禁止显式 `any` 和 `@ts-ignore`、`@ts-nocheck`，预期类型错误只写在 public-api.types.ts；运行库与示例的相对导入带显式扩展名；运行库不得导入 Node 内建模块、不得输出到 console，也不得读取 `Date.now`、`performance.now` 或 `Math.random`；测试只在 public-api.types.ts 中导入 `expectTypeOf`。

## 修改源码后如何验证

- 修改共享原语、公开入口或运行环境后，运行 `pnpm generate`。用 `pnpm check:generated` 核对生成结果。共享原语来自 `shared/runtime-primitives`。各包 `exports` 决定库构建入口和 `tsconfig.base.json` 的源码映射，测试也使用这些映射。
- 只在根 `package.json` 调整运行环境。`engines.node` 决定各发行包的 Node 要求，CI 从每段范围取最低版本。`browserslist` 决定浏览器编译目标。两种语言的快速开始都引用生成的 `engineering/runtimes.md`。
- `pnpm check:architecture` 检查上述架构规则。[工程架构图](https://github.com/Tangerg/dougong/blob/main/engineering/architecture-map.md)
- `pnpm build` 按依赖顺序构建发行包。Vite 输出 JavaScript，`tsc` 根据 `tsconfig.library.json` 检查并生成声明。类型检查失败时构建失败，出错的包不会写入声明。Platform 构建使用 Core 的发行声明，单独构建它及其依赖请用 `pnpm --filter @dougongjs/platform... build`。源码类型检查和测试无需预先构建。
- `pnpm check:docs` 核对中英文参考页与公开导出、错误码。构建后，`pnpm check:consumer` 将 tarball 安装到隔离应用。纯 ES2022 契约分别按 NodeNext 与 Bundler 编译，再在缺少执行环境能力的进程中加载。完整应用分别按两种模块解析模式使用纯 ES 类型编译，并单独检查 DOM、WebWorker 和 Node 类型。Node 直接执行原生 `using`，隔离的 ES 环境运行 TypeScript 降级产物。独立进程分别移除 `Promise.withResolvers`、释放符号或 `Error.isError`，核对各入口的运行要求，并验证 Vite 只打包一个高级原语后仍执行检查。
- `pnpm docs:build` 构建双语站点，检查文档链接，并确认 VitePress 配置中的导航恰好列出每一页一次。新增或删除页面时，一起更新两种语言的首页和导航。升级指南保留最近两个已发布版本的说明，历史版本通过 Git 标签查阅。[升级指南](../guide/upgrading.md)

测试按包执行以下覆盖率下限。[测试准则](https://github.com/Tangerg/dougong/blob/main/engineering/testing.md)

<<< ../../vitest.config.ts#coverage-floors

## 发布

1. 在与 `origin/main` 一致的干净 `main` 上执行 `pnpm release <version>`，例如 `pnpm release 0.17.0`。脚本先运行 `pnpm check`，再更新各包版本，提交 `chore: release <version>`，创建注释标签 `v<version>`，最后原子推送 `main` 与标签。
2. 标签触发构建。工作流核对发布清单中每个包的版本与标签一致，通过 npm trusted publishing 发布这些包并要求来源证明。正式版使用 `latest`。预发布版以第一个标识作为 npm 通道，例如 `0.18.0-beta.1` 发布到 `beta`。若该标识为 `latest`，或被 npm 解释为 SemVer 范围（如 `1`、`x`），发布命令会在创建提交或标签前拒绝该版本。[Release 工作流](https://github.com/Tangerg/dougong/blob/main/.github/workflows/release.yml)
3. 每个包都须在 npm 上把该工作流登记为 trusted publisher。发布中途失败时，修正原因后重新运行工作流，`pnpm publish` 会跳过已经发布的版本。
