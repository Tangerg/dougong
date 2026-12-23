# 快速开始

在应用目录安装 Dougong。

```sh
npm install dougong
```

本站跟随 `main`。使用 npm 发行版时，请先查看[升级指南](./upgrading.md)中的版本差异。

下面的示例启动提供问候服务的插件，同步借用服务得到 `Hello, Dougong`，然后停止 Host。[示例源码](https://github.com/Tangerg/dougong/blob/main/packages/dougong/README.md)

<!--@include: ../../packages/dougong/README.md#quickstart-->

需要外部插件交付时添加 `@dougongjs/platform`；需要信号、计算值与跨副本桥接时添加 `@dougongjs/reactive`。下一步阅读[核心概念](./concepts.md)和[编写插件](./writing-plugins.md)。

## 运行环境

只声明契约的模块从 `dougong/contracts` 导入，TypeScript 使用 `lib: ["ES2022"]`、`types: []` 即可。该入口不初始化执行系统。

发行包采用 ESM，类型支持 Bundler 与 NodeNext 模块解析。以下是 [Node.js 支持范围及浏览器编译目标](https://github.com/Tangerg/dougong/blob/main/engineering/runtimes.md)。

<!--@include: ../../engineering/runtimes.md-->

五个入口都支持 `lib: ["ES2024", "ESNext.Disposable"]`、`types: []`、`skipLibCheck: false`，执行时无需 DOM 或 Node 全局对象。Dougong 提供取消信号，应用按需接入[原生 I/O](./lifetime.md#native-io)、[期限调度](./transactions.md#execution)和[日志](../reference/core-api.md#errors)。

除 `dougong/contracts` 外，所有入口都需要 `Promise.withResolvers`、`Symbol.dispose` 和 `Symbol.asyncDispose`。Core、`dougong/advanced` 和 Platform 还需要原生 `Error.isError`，用于区分真实错误与普通对象。Reactive 可以独立运行。

浏览器编译目标只规定生成代码的语法。请在导入前确认运行环境具备所需的标准 API，缺少任一项时对应入口会拒绝加载。释放资源时直接使用标准键，例如 `await host[Symbol.asyncDispose]()`。

在仓库根目录运行示例。

```sh
pnpm examples
```

## 浏览器原生 ESM

Vite 等打包工具直接按各包的 `exports` 解析。自行托管原生模块时，发布包里的 `dist/` 目录，并在第一个模块脚本之前用 import map 映射包入口：

```html
<script type="importmap">
{
  "imports": {
    "dougong": "/vendor/dougong/dist/index.js",
    "dougong/contracts": "/vendor/dougong/dist/contracts.js",
    "dougong/advanced": "/vendor/dougong/dist/advanced.js",
    "@dougongjs/reactive": "/vendor/reactive/dist/index.js",
    "@dougongjs/platform": "/vendor/platform/dist/index.js"
  }
}
</script>
```
