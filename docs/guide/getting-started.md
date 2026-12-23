# 快速开始

```sh
npm install dougong
```

下面的应用安装一个插件，借用它提供的 Service，然后停止。

<!--@include: ../../packages/dougong/README.md#quickstart-->

接下来阅读[核心概念](./concepts.md)和[编写插件](./writing-plugins.md)，或者运行[示例](../examples.md)。

## 可选的包

| 包 | 用途 |
| --- | --- |
| `@dougongjs/reactive` | 可观察的值，见[响应式状态](./reactive.md) |
| `@dougongjs/platform` | 选择、授权并加载不随应用打包的插件，见[加载外部插件](./platform.md) |

所有包使用同一个版本号，请一起升级。

## 运行环境

包以 ESM 发布，可在支持 ES2024 的环境中直接运行：

- Node.js 24.22 或 26.10 以上
- Chrome 与 Edge 119、Firefox 124、Safari 17.4 以上，以及对应版本的 WebView

不需要 `Symbol.dispose` 或 `using`。TypeScript 项目的 `lib` 或 `types` 要提供 `AbortSignal` 的声明，例如 `DOM`、`WebWorker` 或 `@types/node`。

不使用打包工具时，托管各包的 `dist` 目录，用 import map 指向入口：

```html
<script type="importmap">
{
  "imports": {
    "dougong": "/vendor/dougong/dist/index.js",
    "dougong/contracts": "/vendor/dougong/dist/contracts.js",
    "@dougongjs/reactive": "/vendor/reactive/dist/index.js",
    "@dougongjs/platform": "/vendor/platform/dist/index.js"
  }
}
</script>
```
