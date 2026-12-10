# Application code

Application and agent callers consume the current generation through stable contracts. `host.use` acquires a borrow synchronously and releases it after the callback's complete result settles. A change that would destroy that generation rejects with [`HOST_BUSY`](../reference/errors.md). Once an admitted transition seals entry, affected generations reject new borrows; unaffected generations can continue serving.

```ts
const answer = await host.use(SEARCH, async (search) => {
  return await search.query("Dougong");
});
```

`host.use` and contribution `use` return a Promise for the callback's result. Failures still reject the Promise, and the result does not extend the borrow. Do not save the service reference in a long-lived global from inside the callback. TypeScript cannot prevent a reference escaping; the API guarantees lifetime ownership for the callback's duration.

Borrow the owner when invoking executable contributions:

```ts
const commands = host.contributions(COMMANDS);
const entry = commands.get()[0];
if (entry !== undefined) {
  await commands.use(entry, (command) => command.run());
}
```

`get()` returns a frozen array of `ContributionEntry` records in publication order. Each names the contributing `installation` and its `key`. Holding a snapshot never retains a handler. Enumerate the entries and read display data with `await commands.use(entry, command => command.title)`. Borrow the current value again when the user invokes the command. `use` borrows the current published entry and returns a rejected Promise if unavailable. Changed or replaced values publish a fresh snapshot even when the entries are unchanged. During a Host transition, providers still open to borrows lend their previously published values until the update commits.

`host.diagnostics.get()` is the sole entrypoint for reading a stable Host snapshot. Subscriptions do not replay immediately; notifications carry no payload, so read through `get()` in the callback. Unchanged parts keep their identity: an Installation entry is replaced only when that Installation changes, so observers can compare entries by reference. Import `disposeSymbol` from `dougong` and call `subscription[disposeSymbol]()` to unsubscribe. Bounded `RecordedFailure` diagnostics avoid retaining arbitrary plugin resource graphs through exceptions.

To display contributions after quarantine, obtain the view from `host.contributions(point)` while the Host is healthy. New calls after quarantine synchronously throw [`HOST_QUARANTINED`](../reference/errors.md). Existing views and diagnostics continue to deliver late changes. Once release obligations finish and final notifications arrive, `get()` retains the final snapshot and existing subscriptions detach. An ordinary `stop()` leaves the Host restartable. [Handling quarantine](./transactions.md#quarantine)

Show binding changes, affected installations and execution order from `plan.report`. Pass that same Plan to `host.apply`. Plan again if its base revision changes.

`host.change()` returns a frozen staging interface. It grants no access to the underlying operation list, installation records or commit authority. A pending Installation does not hold a Host reference; its handle begins projecting Engine state only when committed.
