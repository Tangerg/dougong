# 可执行示例

```sh
pnpm examples
pnpm examples:benchmark
```

全部示例位于根目录 `examples/src`，只使用包的公开入口。`pnpm examples:benchmark` 打印每种负载的规模和耗时，可用于比较不同版本。

- 比较独立插件与依赖链的启动时间，并测量批量启动、停止和 Platform 首次激活的耗时。对单个 Registration 交替激活同版本的两个 Artifact 修订，核对每次提交的来源。再逐个复用已安装的 Registration，订阅诊断时核对每次复用的两次状态通知和快照身份。
- 按同一事件名反复预览和激活，检查每次都只匹配目标 Registration 并复用已安装的修订。
- 保持诊断订阅，反复提交空目标，检查快照身份和通知次数都保持不变。
- 在运行中的深依赖链上反复规划末端替换，检查停止顺序和候选列表是否只包含末端插件，并核对每次计划的来源版本。
- 对 2,000 项独立安装分别计时规划和提交。随后订阅 Host 诊断，每次只替换一个运行中的安装，核对提交的来源、修订号和无关安装的快照身份。
- 在同一个 Host 上反复创建并删除空 Group，核对修订号和受影响的安装。再订阅诊断，核对每次状态变化和安装快照的复用。
- 重复捕获含 10,000 个数值的外部配置数组，检查最新值和冻结状态。
- 给每个子 Lifetime 注册一个监听器，再发出事件核对送达数。
- 订阅 Host 诊断后借用服务，分别测量空作用域、持有 10,000 项清理和拥有 1,600 个子作用域的耗时，并核对每次借用进入、退出的两次通知。
- 在每次无关写入后读取含多个输入的计算值，再修改一个输入核对订阅结果。
- 在共享 2,000 个输入的两个计算分支间反复切换，核对每次通知的结果。
- 对共享输入批量写入，核对各派生订阅的通知总数与结果。
- 在同一扩展点反复更新一项贡献，核对通知数、最终值和快照中的 ID 顺序。

## 第一段 · 原子 {#stage-1}

- [01 · Service 与稳定借用](https://github.com/Tangerg/dougong/blob/main/examples/src/01-service.ts)
- [02 · 事件与贡献](https://github.com/Tangerg/dougong/blob/main/examples/src/02-extension-event.ts)
- [03 · 结构化资源](https://github.com/Tangerg/dougong/blob/main/examples/src/03-lifetime.ts)
- [04 · 随值重建资源](https://github.com/Tangerg/dougong/blob/main/examples/src/04-reactive.ts)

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

控制器开始释放时会撤回当前会话中仍在排队的部署，这些请求以 `AbortError` 结束。释放回执会等待本批请求结束。若移除受阻，恢复后的新会话只接受重新提交的请求。[Platform 会话与释放](reference/platform.md)
