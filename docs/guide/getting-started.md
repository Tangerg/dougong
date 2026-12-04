# 快速开始

从 npm 安装 0.15.0 时，使用对应版本的示例。[0.15.0 快速开始](https://github.com/Tangerg/dougong/blob/v0.15.0/docs/guide/getting-started.md)

以下示例使用开发分支的 API。要运行同一版本的示例，请在仓库根目录执行以下命令。

```sh
pnpm install --frozen-lockfile
pnpm examples
```

这段代码安装并启动一个提供问候服务的插件，借用服务得到 `Hello, Dougong`，然后释放 Host。[示例源码](https://github.com/Tangerg/dougong/blob/main/packages/dougong/README.md)

<!--@include: ../../packages/dougong/README.md#quickstart-->

Service 的字符串 ID 是共享身份；其 TypeScript 类型描述值协议。Plugin 是可重复安装的声明，Installation 是带有稳定 ID 的安装位置，Instance 是一次执行产生的运行代次。应用通过 `host.use` 借用当前代次，回调返回的 Promise 完成后释放借用。

运行与源码开发支持 <!-- runtime-baseline:start -->Node.js `^24.22.0 || >=26.10.0`, Chrome ≥ 119, Edge ≥ 119, Firefox ≥ 124, Safari ≥ 17.4<!-- runtime-baseline:end -->。发行物是 ESM，释放协议使用标准 `Symbol.dispose` 与 `Symbol.asyncDispose`。使用仓库固定的 pnpm 版本。

需要外部插件交付时添加 `@dougongjs/platform`；需要信号、观察与跨副本桥接时添加 `@dougongjs/reactive`。两个能力按需导入。

下一步阅读[核心概念](./concepts.md)和[编写插件](./writing-plugins.md)。

TypeScript 配置需要 `ES2024`、`DOM` 与 `ESNext.Disposable` 的 lib 定义；发行类型同时支持 Bundler 与 NodeNext 模块解析。

需要显式释放且运行时没有内建释放符号时，从 `dougong` 导入 `disposeSymbol` 或 `asyncDisposeSymbol` 作为键，例如 `await host[asyncDisposeSymbol]()`。包与适配器使用同一套键，不会修改全局 Symbol。

## 浏览器原生 ESM

Vite 等打包工具直接按各包的 `exports` 解析。自行托管原生模块时，发布包里的 `dist/` 目录，并在第一个模块脚本之前用 import map 映射包入口。以下示例将主包放在 `/vendor/dougong/`。

```html
<script type="importmap">
{
  "imports": {
    "dougong": "/vendor/dougong/dist/index.js",
    "dougong/advanced": "/vendor/dougong/dist/advanced.js"
  }
}
</script>
```
