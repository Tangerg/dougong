# Dougong 可执行示例 / Runnable examples

```sh
pnpm examples
pnpm examples:benchmark
```

从仓库根目录运行。第一条命令构建工作区包并执行十二章示例。第二条执行基准并打印每种负载的规模和耗时。[示例与基准说明](../docs/examples.md)

Run these commands at the repository root. The first builds the workspace packages and runs all twelve examples. The second runs the benchmarks and prints the size and elapsed time for each workload. [Examples and benchmark guide](../docs/en/examples.md)

各章的顺序和入口见[可执行目录 / Runnable suite](./src/suite.ts)。资源交接示例展示等待方何时退出，以及迟到的资源由谁回收。[交接资源 / Resource handoff](./src/retired-acquisition.ts)
