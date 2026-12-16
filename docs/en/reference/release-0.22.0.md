# Dougong 0.22.0

Upgrade the packages you use from `dougong`, `@dougongjs/reactive` and `@dougongjs/platform` to 0.22.0 together, then rebuild your contract packages and plugins. All five entry points run in a pure ES environment. For execution, use TypeScript with `lib: ["ES2024", "ESNext.Disposable"]` and `types: []`. Contract-only modules can still use ES2022.

## Migrating signals from 0.21.0

```ts
import { batch, signal } from "@dougongjs/reactive";

const [count, setCount] = signal(0);
batch(() => {
  setCount(1);
  setCount(2);
});
count.get(); // 2
```

- Replace `count.set(1)` with `setCount(1)`. Sources, computed values and bridges expose a read-only `Signal<T>`. Remove `ReadonlySignal<T>` imports and pass `count` directly to readers.
- Writes inside `batch` or a subscriber take effect at the end of the batch or delivery round. Compute a local value first if you need it inside the callback. Subscribers added before commit see the final change. Use events to record individual actions.
- `computed.subscribe` only notifies when the derived result changes. Subscribe to inputs to track input changes. Move subscriptions, `bridge` and `observe` outside `computed` and give them an explicit owner. Creating them during computation throws a `TypeError`. [Reactive state and observation](../guide/reactive.md)

## Cancellation, deadlines and errors

1. Call `createCancellation()` and pass `source.signal` to Host and Platform operations. Change task parameters from native `AbortSignal` to `CancellationSignal` from `dougong`. Replace `onAbort(signal, listener)` from `dougong/advanced` with `signal.onAbort(listener)`. Release the returned `Disposable` to unsubscribe.
2. Combine signals created by the same Core. The first cancellation reason reaches all linked signals before listeners run. Forward cancellation to native APIs such as `fetch` in application code and release the subscription when done. [Native I/O example](../guide/lifetime.md#native-io)
3. Replace `shutdownTimeoutMilliseconds` and `restorationTimeoutMilliseconds` with the scheduling functions `shutdownDeadline` and `restorationDeadline`. Omit either for an unbounded wait. The Host continues tracking cleanup after expiry. [Scheduling example](../guide/transactions.md#execution)
4. Supply a synchronous `log` to receive plugin logs. Configure `onError` for background failures. Unhandled failures and errors that escape the final reporter surface as unhandled Promise rejections and may terminate the process. [Errors and cancellation](./core-api.md#errors)

## Contracts and delivery

- Keep declaring optional dependencies with `optional(TOKEN)`. Read the ID through `requirement.id` in place of `requirement.service.id`.
- Returning to a previous Artifact for an installation or update requests `load` admission again and calls the loader. Allow repeated loads of the same revision.
- Check for `MANIFEST_INVALID` when validating a Manifest. Field validation sets `cause` to a `TypeError`. Errors thrown while reading fields retain the original exception as their cause. [Platform API](./platform.md)

[Full changes since 0.21.0](https://github.com/Tangerg/dougong/compare/v0.21.0...v0.22.0) · [中文发布说明](../../reference/release-0.22.0.md)
