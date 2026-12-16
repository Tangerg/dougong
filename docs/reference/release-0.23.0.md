# Dougong 0.23.0

将应用使用的 `dougong`、`@dougongjs/reactive` 和 `@dougongjs/platform` 一起升级到 0.23.0。即使类型检查通过，也请核对依赖回调先后顺序的代码。

## 从 0.22.0 迁移订阅

**通知顺序有破坏性变化。** 每轮先提交源写入，算完有订阅的依赖图，再调用订阅者。所有源通知都先于派生通知。源订阅者仍可撤销尚未投递的回调，但对应的计算已经完成。订阅回调里的写入在下一轮提交。

如果过去在一个回调里读取单价，再等另一个回调更新总价，现在可以用一个 `computed` 同时读取单价和数量，只订阅总价。

```ts
import { batch, computed, disposeSymbol, signal } from "@dougongjs/reactive";

const [price, setPrice] = signal(10);
const [quantity, setQuantity] = signal(1);
const total = computed(() => price.get() * quantity.get());
const totals: number[] = [];
const subscription = total.subscribe(() => {
  totals.push(total.get());
});

batch(() => {
  setPrice(12);
  setQuantity(2);
});
subscription[disposeSymbol]();
totals; // [24]
```

派生值或抛出的错误按 `Object.is` 比较，只有结果改变才继续向下游传播。结果不变的分支可以跳过下游计算和通知。`batch` 内普通读取仍看到上一次提交的值。[响应式与观察](../guide/reactive.md)

## 运行时修复

- 刷新已缓存的深层计算链时，即使每层都先读取同一个变化源，也会迭代检查输入，避免层层递归导致栈溢出。
- [快照](./core-api.md)在读取过程中被自身的读取函数标记为失效时，会丢弃这次的值或错误并重新读取。读取函数最终须能在不触发失效的情况下完成。
- Host 移除目标 Group 时，[Platform 诊断](./platform.md)先反映移除结果，再向尚未完成的加载器发送取消通知。
- [期限调度器](../guide/transactions.md#execution)可以在返回前调用 `expire`。调度器抛错或返回无效句柄时，调用方会收到注册失败的原因。合法的计时任务只会到期一次。

[与 0.22.0 的完整差异](https://github.com/Tangerg/dougong/compare/v0.22.0...v0.23.0) · [English release notes](../en/reference/release-0.23.0.md)
