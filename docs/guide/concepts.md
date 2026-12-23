# 核心概念

| 概念 | 含义 |
| --- | --- |
| Contract | 插件之间的约定，由种类和 id 确定。有 Service、扩展点和 Event 三种 |
| Service | 一个插件提供、其他插件使用的能力。同一时刻只有一个提供者 |
| 扩展点 | 任意多个插件往里添加条目。怎样选择、排序由读取的一方决定 |
| Event | 一次性的通知，只送达当时的监听者 |
| Plugin | 一份声明：需要什么、提供什么、怎样启动。它自己不持有任何东西，可以重复安装 |
| Installation | 安装在 Host 中的一个插件，用 id 标识 |
| Instance | Installation 的一次运行，重启会产生新的 Instance |
| Lifetime | 拥有 Instance 打开的资源和进行中的工作 |
| Host | 运行所有 Installation，执行变更 |
| Plan | 一次变更将会做什么 |

## 依赖怎样起作用

- 提供者先启动、后停止。互不依赖的插件同时启动。
- 插件在启动时得到所需的 Service，此后引用不变。提供者被替换时，使用它的插件一起重启。
- 扩展点不是依赖。贡献者来来去去，读取者一直运行，每次读到当时的条目。
- 应用不属于任何插件，通过 `host.use` 在一次调用期间借用 Service。

## 每个事实只有一个所有者

| 事实 | 所有者 | 读取 | 改变 |
| --- | --- | --- | --- |
| 安装了什么、由谁提供、哪些在运行 | Host | `host.diagnostics` | `host.apply`、`start`、`stop` |
| 打开了哪些资源，还有哪些工作 | 各个 Lifetime | `host.inspect()` | `defer`、`track`、`spawn`、`child` |
| 扩展点中有什么 | 添加条目的 Instance | `get()` | `add` 返回的 `update` 与 `remove` |
| 想要外部插件的哪个版本 | Platform | `platform.diagnostics` | `platform.select`、`deselect` |
| 应用自己的状态 | 持有写入函数的代码 | signal 的 `get()` | signal 的写入函数 |

其他内容都由它们推导得出，不单独保存。例如贡献是否可见，取决于它的 Instance 是否已经提交，没有另外的“发布”步骤。

## 边界

Host 管理执行和资源，不是沙箱。插件与应用运行在同一个环境中，拥有相同的权限。不受信任的代码要放进 Worker、进程或沙箱 iframe，再由一个插件与它通信。
