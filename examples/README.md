# Dougong 可执行示例 / Runnable examples

```sh
pnpm examples
pnpm examples:benchmark
```

从仓库根目录运行。第一条命令构建工作区包并执行十二章示例。第二条比较独立插件和依赖链的启动时间，并测量 2000 个独立插件的启动、停止和 Platform 激活。[中文示例导航](../docs/examples.md)

Run these commands at the repository root. The first builds the workspace packages and runs all twelve examples. The second measures startup for independent plugins and a dependency chain, then the start, stop and Platform activation of 2000 independent plugins. [English examples guide](../docs/en/examples.md)

各章的顺序和入口见[可执行目录 / Runnable suite](./src/suite.ts)。资源交接示例展示等待方何时退出，以及迟到的资源由谁回收。[交接资源 / Resource handoff](./src/retired-acquisition.ts)
