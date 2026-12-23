# Using a Host

```ts
import { createHost, install } from "dougong";

const host = createHost({
  name: "editor",
  log: ({ level, message, details }) => console[level](message, ...details),
  onError: ({ installation, error }) => report(installation, error),
});
await host.apply(await host.plan([install("storage", { plugin: storage })]));
await host.start();
```

`log` receives what plugins write to their `logger`. `onError` receives failures that no caller is waiting for, such as an error in a background task. Without `onError` they become unhandled Promise rejections.

## Borrowing {#borrow}

```ts
const title = host.use(Settings, (settings) => settings.title);
const results = await host.use(Search, (search) => search.query("dougong"));
```

`host.use` passes the Service to the callback and returns its result. If the callback returns a Promise or something else that can be awaited, you get a Promise of it, and the loan lasts until that settles. A change that would stop the provider during the loan is refused with [`HOST_BUSY`](../reference/errors.md).

Do not keep the Service outside the callback, because its provider can be replaced at any time. If the Service is not available, `use` throws `SERVICE_UNAVAILABLE`. With `optional(Search)`, a running Host without a provider passes `undefined`.

## Extension points

```ts
const commands = host.contributions(Commands);
const [first] = commands.get();
if (first) await commands.use(first, (command) => command.run());
```

`host.contributions` returns the same kind of view that [plugins receive](./writing-plugins.md#contributions). It stays valid: it is empty while the Host is stopped and fills again after a restart. `use` finds the entry by its `installation` and `key`, passes its current value, and throws `CONTRIBUTION_UNAVAILABLE` if it is gone.

Views, diagnostics and signals are all [`Readable`](./reactive.md#readable), so React can read them directly:

```tsx
const commands = host.contributions(Commands);

function Menu() {
  const entries = useSyncExternalStore(commands.subscribe, commands.get);
  return entries.map(({ installation, key, value }) => (
    <button key={`${installation}/${key}`}>{value.title}</button>
  ));
}
```

`get()` returns the same object until something changes. While nobody has subscribed, a view keeps the last content it returned until the next read.

## Diagnostics {#diagnostics}

`host.diagnostics` tells the status and revision of the Host, what is installed, who provides which Service, and what went wrong in the last command.

`host.inspect()` lists the Instances that still hold something, including those that are starting or stopping. Each has a tree of Lifetimes with the number of unfinished tasks and open resources. If a stop or a change does not come to an end, look there for the reason. [Example 07](https://github.com/Tangerg/dougong/blob/main/examples/src/07-diagnostics.ts) shows how.
