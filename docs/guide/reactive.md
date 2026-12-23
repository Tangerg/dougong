# 响应式状态

`@dougongjs/reactive` 提供可以观察的值，没有依赖，可以单独使用。

```ts
import { batch, computed, signal } from "@dougongjs/reactive";

const [origin, setOrigin] = signal("https://api.example");
const [account, setAccount] = signal("alice");
const endpoint = computed(() => `${origin.get()}/events/${account.get()}`);

const stop = endpoint.subscribe(() => console.log(endpoint.get()));
batch(() => {
  setOrigin("https://edge.example");
  setAccount("bob");
}); // https://edge.example/events/bob
stop();
```

- `signal(initial)` 返回值和写入函数。所有者保留写入函数，其他代码只得到值。
- `computed(calculate, equals?)` 由其他值推导。没有订阅时在读取时计算，有订阅时在来源变化后计算。结果与上次相等时不通知，默认用 `Object.is` 比较。
- `batch(operation)` 合并通知。写入立即生效，监听者等最外层的 `batch` 结束后运行一次。

计算函数只负责计算，在其中写入 signal 会抛出 `TypeError`，依赖自己也是。它抛出的其他错误由读取者得到。

## Readable {#readable}

所有可以观察的值都是 `Readable`：

| 成员 | 作用 |
| --- | --- |
| `get()` | 返回当前值。没有变化时返回同一个值 |
| `subscribe(listener)` | 每次变化后调用 `listener`，返回取消函数。不会为当前值调用 |

`host.diagnostics`、`platform.diagnostics` 和扩展点视图也是 `Readable`，所以可以放进 `computed`，也可以交给 [`observe`](./lifetime.md#observe) 或 React 的 `useSyncExternalStore(value.subscribe, value.get)`。

监听者抛出的错误成为未处理的 Promise 拒绝，不影响写入者和其他监听者。

## 桥接 {#bridge}

`computed` 只跟踪由同一份 `@dougongjs/reactive` 创建的值。其他来源用 `bridge` 接入，例如浏览器状态，或另一个打包产物中的值：

```ts
import { bridge, computed } from "@dougongjs/reactive";

const [online, close] = bridge({
  get: () => navigator.onLine,
  subscribe(listener) {
    const controller = new AbortController();
    addEventListener("online", listener, { signal: controller.signal });
    addEventListener("offline", listener, { signal: controller.signal });
    return () => controller.abort();
  },
});
const status = computed(() => (online.get() ? "online" : "offline"));
```

`close` 结束对来源的订阅。在插件中写 `lifetime.defer(close)`。
