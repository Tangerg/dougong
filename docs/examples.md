# 可执行示例

```sh
pnpm examples
pnpm examples:benchmark
```

全部示例位于根目录 `examples/src`，只使用包的公开入口。benchmark 对比独立插件和依赖链，再启动、停止并激活 2000 个独立插件，让随插件数增长的单插件开销保持可见。时间用于观察，不充当正确性门槛。

## 第一段 · 原子 {#stage-1}

- [01 · Service 与稳定借用](https://github.com/Tangerg/dougong/blob/main/examples/src/01-service.ts)
- [02 · 事件与贡献](https://github.com/Tangerg/dougong/blob/main/examples/src/02-extension-event.ts)
- [03 · 结构化资源](https://github.com/Tangerg/dougong/blob/main/examples/src/03-lifetime.ts)
- [04 · 响应式代次](https://github.com/Tangerg/dougong/blob/main/examples/src/04-reactive.ts)

## 第二段 · 组合 {#stage-2}

- [05 · 配置与失败](https://github.com/Tangerg/dougong/blob/main/examples/src/05-configuration-failure.ts)
- [06 · 契约与分组](https://github.com/Tangerg/dougong/blob/main/examples/src/06-contracts-groups.ts)
- [07 · 只读诊断](https://github.com/Tangerg/dougong/blob/main/examples/src/07-diagnostics.ts)
- [08 · 外部代码与懒激活](https://github.com/Tangerg/dougong/blob/main/examples/src/08-platform.ts)

## 第三段 · 真实应用 {#stage-3}

- [09 · 媒体应用 Planet](https://github.com/Tangerg/dougong/blob/main/examples/src/09-planet.ts)
- [10 · 工作台 Lynx](https://github.com/Tangerg/dougong/blob/main/examples/src/10-lynx.ts)
- [11 · 声明式部署](https://github.com/Tangerg/dougong/blob/main/examples/src/11-declarative-plan.ts)
- [12 · 模块图失效](https://github.com/Tangerg/dougong/blob/main/examples/src/12-hot-module-replacement.ts)

声明式部署按提交顺序执行请求。每次请求把整组 Artifact 交给 Platform 选择，再用一次激活提交需要安装和移除的项目。插件的加载、授权或 setup 回调应避免等待同一队列中的后续请求。[部署控制器源码](https://github.com/Tangerg/dougong/blob/main/examples/src/deployment-controller.ts)
