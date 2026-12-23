# 示例

每个示例都是一个可以直接运行的文件，末尾的注释是它的输出。

| 示例 | 内容 |
| --- | --- |
| [01-service](https://github.com/Tangerg/dougong/blob/main/examples/src/01-service.ts) | 提供、依赖和借用一个 Service |
| [02-contributions-and-events](https://github.com/Tangerg/dougong/blob/main/examples/src/02-contributions-and-events.ts) | 用扩展点收集命令，用事件发出通知 |
| [03-lifetime](https://github.com/Tangerg/dougong/blob/main/examples/src/03-lifetime.ts) | 停止时先结束工作，再关闭资源 |
| [04-reactive](https://github.com/Tangerg/dougong/blob/main/examples/src/04-reactive.ts) | 地址变化时重新建立连接 |
| [05-failure](https://github.com/Tangerg/dougong/blob/main/examples/src/05-failure.ts) | 变更失败后恢复原状 |
| [06-workspaces](https://github.com/Tangerg/dougong/blob/main/examples/src/06-workspaces.ts) | 每个工作区使用同样的插件和各自的 Service |
| [07-diagnostics](https://github.com/Tangerg/dougong/blob/main/examples/src/07-diagnostics.ts) | 查看安装了什么，以及停止时在等待什么 |
| [08-platform](https://github.com/Tangerg/dougong/blob/main/examples/src/08-platform.ts) | 需要时加载外部插件，再更新它 |
| [09-player](https://github.com/Tangerg/dougong/blob/main/examples/src/09-player.ts) | 播放器从多个来源取得曲目，切换时结束上一首 |
| [10-deployment](https://github.com/Tangerg/dougong/blob/main/examples/src/10-deployment.ts) | 按描述部署一组插件，失败时保留原来的版本 |

在仓库根目录运行：

```sh
pnpm install
pnpm examples
pnpm examples:benchmark
```

最后一条命令测量 100 个和 2,000 个插件时各项操作的耗时。
