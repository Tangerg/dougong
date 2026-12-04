# Dougong 可执行示例 / Runnable examples

```sh
pnpm examples
pnpm examples:benchmark
```

从仓库根目录运行。第一条命令构建工作区包并执行十二章示例。第二条比较独立插件和依赖链的启动时间。[中文示例导航](../docs/examples.md)

Run these commands at the repository root. The first builds the workspace packages and runs all twelve examples. The second measures startup for independent plugins and a dependency chain. [English examples guide](../docs/en/examples.md)

各章的顺序和入口见[可执行目录 / Runnable suite](./src/suite.ts)。关于取消后仍可能返回的资源，可对照[放弃等待 / Abandon a wait](./src/abandon-on-abort.ts) 与[交接资源 / Hand off a resource](./src/retired-acquisition.ts)。
