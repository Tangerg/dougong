# 快速开始

在应用中安装 Dougong 0.20.0。

```sh
npm install dougong@0.20.0
```

这段代码安装并启动一个提供问候服务的插件，借用服务得到 `Hello, Dougong`，然后释放 Host。[示例源码](https://github.com/Tangerg/dougong/blob/v0.20.0/packages/dougong/README.md)

<!--@include: ../../packages/dougong/README.md#quickstart-->

需要外部插件交付时添加 `@dougongjs/platform`；需要信号、观察与跨副本桥接时添加 `@dougongjs/reactive`。下一步阅读[核心概念](./concepts.md)和[编写插件](./writing-plugins.md)。

## 运行环境

支持 <!-- runtime-baseline:start -->Node.js `^24.22.0 || >=26.10.0`, Chrome ≥ 119, Edge ≥ 119, Firefox ≥ 124, Safari ≥ 17.4<!-- runtime-baseline:end -->。发行物是 ESM，TypeScript 需要 `ES2024`、`DOM` 与 `ESNext.Disposable` 的 lib 定义，类型同时支持 Bundler 与 NodeNext 模块解析。

释放协议使用标准 `Symbol.dispose` 与 `Symbol.asyncDispose`。运行时没有内建释放符号时，从 `dougong` 导入 `disposeSymbol` 或 `asyncDisposeSymbol` 作为键，例如 `await host[asyncDisposeSymbol]()`；不会修改全局 Symbol。

要运行仓库中的示例，检出 `v0.20.0` 后在根目录执行：

```sh
pnpm install --frozen-lockfile
pnpm examples
```

## 浏览器原生 ESM

Vite 等打包工具直接按各包的 `exports` 解析。自行托管原生模块时，发布包里的 `dist/` 目录，并在第一个模块脚本之前用 import map 映射包入口：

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
