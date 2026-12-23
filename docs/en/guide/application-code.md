# Application code

Application code borrows a committed Service. Choose `host.useSync` for synchronous reads and `host.use` when the callback may return a Promise. Both acquire the borrow immediately. Keep Service references inside the callback and return results that can stand on their own. TypeScript cannot prevent a callback from saving a reference elsewhere.

```ts
const available = host.useSync(SEARCH, (search) => search.available);
const answer = await host.use(SEARCH, async (search) => {
  return await search.query("Dougong");
});
```

`useSync` releases the borrow before returning or throwing. `use` releases it when the result settles. Changes affecting a borrowed generation reject with [`HOST_BUSY`](../reference/errors.md). Other generations continue to serve. If work still needs the Service after the callback returns, use `host.use` and return a Promise covering all that work.

## Contributions

Executable functions in contributions are called through a borrow too:

```ts
const commands = host.contributions(COMMANDS);
const entry = commands.get()[0];
if (entry !== undefined) {
  await commands.use(entry, (command) => command.run());
}
```

`get()` lists `installation` and `key` in publication order. Within one point this pair identifies a slot. Separate installations can use the same key. Readers decide selection, order and conflict handling.

### Identifying a publication

A slot can be published many times. Compare `installation` and `key` to identify its position. Compare entry references to identify one publication. Pass an earlier entry to `commands.use` to run the latest value. To run only the publication you saw, check the entry after borrowing.

```ts
const selected = commands.get()[0];
if (selected) {
  using lease = commands.retain(selected);
  if (lease?.entry === selected) await lease.value.run();
}
```

Each row from `retainContributions` has an `entry` and a `value`. Always read fresh rows after a notification. Even when `previous.entry === current.entry`, the previous row's `value` has expired. Applications may key derived results by `entry` and decide when to reuse them. An entry contains only address data and conveys no lease.

### Choosing a borrow

| Need | Approach |
| --- | --- |
| Show a title and run the command later | Read the title with `use` and keep the entry identity. Borrow again with `use` at execution time |
| Keep one reference for the duration of an operation | Call `retain(entry)`, check for `undefined` and release the lease in `finally` |
| Share one selection across readers | Use `retainContributions`. Call `get()` again after notification. Only identity fields remain readable on expired rows |

A handler may synchronously update or withdraw another contribution. For sequential dispatch, choose identities and order first, then borrow each value according to application policy. A notification can invalidate the selection partway through a loop. See [Core API](../reference/core-api.md#contributions-and-events) for selection and release behavior.

### Reading related values

`host.stateRevision` tracks commits of the execution graph. A running plugin can publish a value update independently. Separate reads may observe different publications, especially across an `await`. For fields that must share one version, have their owner publish them together in one value. `batchSnapshotNotifications` only defers notification delivery.

## Startup and external state

Use `setup` to read dependencies and register contributions. Publish external application state after `host.start()` or `host.apply()` succeeds. If a later application step fails, retract exposed references and return leases before stopping the Host. Graph rollback cannot undo external writes.

## Diagnostics

`host.diagnostics` reports commits and status. `host.instances` reports the resources each Instance holds. Borrows and tasks notify only the latter, so a screen that follows commits can subscribe to the former alone. Subscriptions do not replay and notifications carry no payload, so call `get()` in the callback. Compare rows by reference. Unchanged Installations, Groups and Instances keep their rows when an earlier row disappears. A new Installation or Group gets a new row even if it reuses the same ID. To unsubscribe, call `subscription[Symbol.dispose]()`. Errors appear as bounded `RecordedFailure` data that keeps no resources from plugin exceptions.

Check `host.status` when dispatching work. On `quarantined`, stop new work and keep the diagnostics your application needs. Existing views can still show release progress. See [handling after quarantine](./transactions.md#quarantine).

## Changes

`host.change()` returns a frozen object that only records intent. Show the binding changes, affected installations and execution order from `plan.report`, then pass that same Plan to `host.apply`; plan again when the baseline revision is stale.
