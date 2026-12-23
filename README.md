# Dougong

简体中文 · [English](./README.en.md)

Dougong 把 TypeScript 应用拆成插件。插件声明自己需要什么、提供什么，Host 按依赖启动它们，在停止或替换时关闭它们打开的资源。一次变更要么全部生效，要么恢复原状。

| 包 | 内容 |
| --- | --- |
| `dougong` | 插件、Host、变更和资源的生命周期。`dougong/contracts` 单独提供 Contract |
| `@dougongjs/reactive` | signal、计算值和批量更新 |
| `@dougongjs/platform` | 选择、授权并加载不随应用打包的插件 |

[快速开始](https://tangerg.github.io/dougong/guide/getting-started) · [核心概念](https://tangerg.github.io/dougong/guide/concepts) · [示例](https://tangerg.github.io/dougong/examples) · [升级指南](https://tangerg.github.io/dougong/guide/upgrading) · [参与开发](./CONTRIBUTING.md)

MIT License.
