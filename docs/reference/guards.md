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
| `types.precise` | 禁止显式 any |
| `callbacks.readonly` | Port 与 Control 使用只读函数属性 |
| `tests.types` | 编译期断言归 public-api.types.ts |
| `runtime.portable` | 运行库的 ESM 导入、import-equals 和全局 CommonJS `require` 均禁止依赖 Node 内建模块 |
| `exports.public` | 跨包导入须经包清单声明的源码入口，公开入口只包含具名再导出 |
| `modules.esm` | 相对源码导入具有显式运行时扩展名，发行类型支持 NodeNext |
| `reactive.independent` | reactive 保持零外部依赖 |
| `vocabulary.current` | 在运行库与公开 API 中检查退休词汇；运行库、examples 与 tooling 的项目自有生产声明须使用完整名称 |
| `logging.port` | 库日志由 Logger 端口控制 |
| `policy.explicit` | 库策略不读取环境时钟或随机数 |
| `lifetime.owner` | Lifetime 根仅由执行层或既有树创建 |
| `contracts.owner` | 固定 Contract ID 只有一个定义所有者 |

## 修改源码后如何验证

- 修改包的 `exports`、共享协议或运行版本策略后，运行 `pnpm generate`，再用 `pnpm check:generated` 检查仓库中的生成副本。运行版本由 `tooling/runtime-baseline.mjs` 定义。
- `pnpm check:architecture` 检查模块循环、依赖方向及上表的源码规则。`pnpm examples` 从工作区构建包并实际运行示例。[工程架构图](https://github.com/Tangerg/dougong/blob/main/engineering/architecture-map.md)
- 构建后运行 `pnpm check:api`，核对发行声明、双语导出与错误码参考、站点导航。`pnpm check:consumer` 把实际 tarball 安装到隔离应用，用 Node 和 Chromium、Firefox、WebKit 验证入口与释放协议，并覆盖浏览器缺少原生释放符号的情况。
- `pnpm docs:build` 构建双语站点并检查文档链接。新增或删除页面时，一起更新两种语言的首页和导航。升级指南保留最近两个已发布版本的说明，历史版本通过 Git 标签查阅。[升级指南](../guide/upgrading.md)

测试按包执行以下覆盖率下限。[测试准则](https://github.com/Tangerg/dougong/blob/main/engineering/testing.md)

<<< ../../vitest.config.ts#coverage-floors

## 发布与中断恢复

1. 在 Linux 或 macOS 使用仓库规定的 Node 与 pnpm，并确认 Git 2.48 以上（含 2.48）、npm 和 pnpm 在 PATH 中。工作区应干净，`main` 与 `origin` 的目标分支一致。先为各包配置 npm 注册表和身份验证。
2. 将 `VERSION` 设为目标版本，然后执行 `pnpm release "$VERSION" --tag=latest --dry-run`。预发布使用约定的渠道，例如 `--tag=next`。省略命令行标签时，每个包都须提供 `publishConfig.tag`。预演在目标版本运行完整检查，并保留通过消费者验证的归档供检查。
3. 正式发布时使用相同的版本和渠道，去掉 `--dry-run`。流程在记录 Git 提交、标签并推送前，会从注册表回读各包，核对归档内容和渠道指向。
4. 上传中断后，先核实注册表、远端引用和本地 checkout。已接受的 npm 版本会保留。使用原版本和原渠道重新执行，发布工具会先核验已经存在的包。若工具报告仍存活的进程组、保留的归档目录或索引，应先按输出核实进程和 Git 状态，再处理所列文件并恢复发布。[发布实现](https://github.com/Tangerg/dougong/tree/main/tooling/release)
