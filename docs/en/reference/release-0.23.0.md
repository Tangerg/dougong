# Dougong 0.23.0

Upgrade the packages you use from `dougong`, `@dougongjs/reactive` and `@dougongjs/platform` to 0.23.0 together. Check any code that depends on callback order, even if it still type-checks.

## Migrating subscriptions from 0.22.0

**Notification order has changed.** Each round commits source writes and settles observed computations before invoking subscribers. All source notifications precede derived notifications. A source subscriber can withdraw a pending callback, but its computation has already run. Writes from a subscriber commit in the next round.

If you previously read one input in a callback and waited for another callback to update the total, compute the total from both inputs and subscribe to it once.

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

A derived value or error propagates only when it changes under `Object.is`. A branch with an unchanged result skips downstream work. Ordinary reads inside `batch` still see the last committed values. [Reactive signals and observation](../guide/reactive.md)

## Runtime fixes

- Refreshing a deep cached computation chain now checks inputs iteratively, including when each level reads the same changed source first.
- A [snapshot](./core-api.md) invalidated by its own reader discards that attempt's value or error and reads again. The reader must eventually finish without invalidating itself.
- When a Host removes the target Group, [Platform diagnostics](./platform.md) reflect the removal before pending loaders receive cancellation.
- A [deadline scheduler](../guide/transactions.md#execution) can call `expire` before returning. If it throws or returns an invalid handle, the registration error reaches the caller. A valid alarm can expire only once.

[Full changes since 0.22.0](https://github.com/Tangerg/dougong/compare/v0.22.0...v0.23.0) · [中文发布说明](../../reference/release-0.23.0.md)
