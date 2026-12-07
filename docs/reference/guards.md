# 仓库检查与发布

提交前运行 `pnpm check`。它会依次检查生成文件、类型、lint、格式、测试与覆盖率、未使用代码和架构约束，随后构建并执行示例，核对发行 API、打包消费者和文档。首次运行前用 `pnpm exec playwright install` 安装浏览器，Linux CI 使用 `pnpm exec playwright install --with-deps`。

## 架构规则

| 规则 | 含义 |
| --- | --- |
| `ownership.package` | 每个源码包必须声明责任 |
| `ownership.module` | 生产源码必须属于已声明职责，不能依赖工作区测试、工具或其他非生产目录 |
| `direction.package` | 包依赖只能沿声明方向 |
| `direction.module` | 低层不得导入高层责任 |
| `types.suppressions` | 禁止静默禁用类型检查 |
| `callbacks.readonly` | Port 与 Control 使用只读函数属性 |
| `exports.public` | 跨包导入须经包清单声明的源码入口，公开入口只包含具名再导出 |
| `modules.esm` | 相对源码导入具有显式运行时扩展名，发行类型支持 NodeNext |
| `reactive.independent` | reactive 保持零外部依赖 |
| `vocabulary.current` | 在运行库与公开 API 中检查退休词汇；运行库、examples 与 tooling 的项目自有生产声明须使用完整名称 |
| `lifetime.owner` | Lifetime 根仅由执行层或既有树创建 |
| `contracts.owner` | 固定 Contract ID 只有一个定义所有者 |

机械性的源码规则由 [oxlint 配置](https://github.com/Tangerg/dougong/blob/main/.oxlintrc.json)执行：全库禁止显式 `any`；运行库不得导入 Node 内建模块、不得输出到 console，也不得读取 `Date.now`、`performance.now` 或 `Math.random`；测试只在 public-api.types.ts 中导入 `expectTypeOf`。

## 修改源码后如何验证

- 修改包的 `exports`、共享协议或运行版本策略后，运行 `pnpm generate`，再用 `pnpm check:generated` 检查仓库中的生成副本。运行版本由 `tooling/runtime-baseline.mjs` 定义。
- `pnpm check:architecture` 检查模块循环、依赖方向及上表的源码规则。`pnpm check:examples` 构建工作区包，在独立 Node 进程中执行示例和基准命令并核对输出。[工程架构图](https://github.com/Tangerg/dougong/blob/main/engineering/architecture-map.md)
- 构建后运行 `pnpm check:api`，核对发行声明、双语导出与错误码参考，以及首页是否链接每一页。`pnpm check:consumer` 把实际 tarball 安装到隔离应用，用 Node 和 Chromium、Firefox、WebKit 验证入口与释放协议，并覆盖浏览器缺少原生释放符号的情况。
- `pnpm docs:build` 构建双语站点，检查文档链接，并确认 VitePress 配置中的导航恰好列出每一页一次。新增或删除页面时，一起更新两种语言的首页和导航。升级指南保留最近两个已发布版本的说明，历史版本通过 Git 标签查阅。[升级指南](../guide/upgrading.md)

测试按包执行以下覆盖率下限。[测试准则](https://github.com/Tangerg/dougong/blob/main/engineering/testing.md)

<<< ../../vitest.config.ts#coverage-floors

## 发布

1. 在与 `origin/main` 一致的干净 `main` 上执行 `pnpm release <version>`，例如 `pnpm release 0.17.0`。脚本先运行 `pnpm check`，再更新各包版本，提交 `chore: release <version>`，创建注释标签 `v<version>`，最后原子推送 `main` 与标签。
2. 标签触发构建。工作流核对发布清单中每个包的版本与标签一致，通过 npm trusted publishing 发布这些包并要求来源证明。正式版使用 `latest`。预发布版以第一个标识作为 npm 通道，例如 `0.18.0-beta.1` 发布到 `beta`。若该标识为 `latest`，或被 npm 解释为 SemVer 范围（如 `1`、`x`），发布命令会在创建提交或标签前拒绝该版本。[Release 工作流](https://github.com/Tangerg/dougong/blob/main/.github/workflows/release.yml)
3. 每个包都须在 npm 上把该工作流登记为 trusted publisher。发布中途失败时，修正原因后重新运行工作流，`pnpm publish` 会跳过已经发布的版本。
