# Application code

Applications borrow the current generation through stable contracts. `host.use` takes a borrow synchronously and returns it after the callback's result settles; the Promise fulfills with that result or rejects with its reason. Do not keep the Service reference beyond the callback: TypeScript cannot prevent it from escaping, and the borrow is valid only during the call.

```ts
const answer = await host.use(SEARCH, async (search) => {
  return await search.query("Dougong");
});
```

While a borrow is active, a change that would destroy its generation rejects with [`HOST_BUSY`](../reference/errors.md); unaffected generations keep serving.

## Contributions

Executable functions in contributions are called through a borrow too:

```ts
const commands = host.contributions(COMMANDS);
const entry = commands.get()[0];
if (entry !== undefined) {
  await commands.use(entry, (command) => command.run());
}
```

`get()` returns entries in publication order; they are `installation` and `key` data and hold no handler. Read a title through `use` for display, and borrow the current value again when the user runs the command. A value update publishes a new snapshot even when the entry is unchanged. To hold a value across synchronous renders, use `retain` or `retainContributions`; see the [Core API](../reference/core-api.md).

## Diagnostics

`host.diagnostics.get()` is the only way to read a Host snapshot. Subscriptions do not replay and notifications carry no payload, so call `get()` in the callback. An Installation's row is replaced only when that Installation changes, so rows can be compared by reference. To unsubscribe, import `disposeSymbol` from `dougong` and call `subscription[disposeSymbol]()`. Errors appear as bounded `RecordedFailure` data that keeps no resources from plugin exceptions.

After quarantine a new `host.contributions(point)` call throws, so obtain the view while the Host is healthy if contributions must stay visible afterward. [Handling after quarantine](./transactions.md#quarantine)

## Changes

`host.change()` returns a frozen object that only records intent. Show the binding changes, affected installations and execution order from `plan.report`, then pass that same Plan to `host.apply`; plan again when the baseline revision is stale.
