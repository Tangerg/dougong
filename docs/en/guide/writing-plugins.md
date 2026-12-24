# Writing plugins

```ts
import { definePlugin } from "dougong";
import { event, extensionPoint, service } from "dougong/contracts";

interface Storage {
  save(file: string): Promise<void>;
}
const Storage = service<Storage>("editor/storage");
const Commands = extensionPoint<{ title: string; run(): Promise<void> }>("editor/commands");
const Saved = event<{ file: string }>("editor/saved");

const editor = definePlugin({
  name: "editor",
  requires: { storage: Storage },
  setup({ dependencies, contributions, events, lifetime }) {
    const window = openWindow();
    lifetime.defer(() => window.close());
    contributions.add(Commands, "save", {
      title: "Save",
      async run() {
        await dependencies.storage.save(window.file);
        await events.emit(Saved, { file: window.file });
      },
    });
  },
});
```

`definePlugin` returns the declaration unchanged. It only helps TypeScript to infer the types. A declaration consists of:

| Field | Meaning |
| --- | --- |
| `name` | The name that diagnostics and logs show |
| `requires` | The Services and extension points it needs. The keys become the names in `dependencies` |
| `provides` | The Services it provides. `setup` has to return a value for every key |
| `configuration` | An optional schema for the configuration |
| `setup(context, configuration)` | Starts the plugin. It can be asynchronous |

`install` and `replace` record the declaration as it is at that moment. Changing the objects later has no effect.

## Contracts

A Contract is identified by its kind and id. Two modules that create one with the same id have the same Contract, so begin the id with the name of your application or module. A Contract can share its name with its type, and a single import brings both.

- `service<T>(id)` needs a provider. Without one the change is refused.
- `optional(service)` gives `undefined` while there is no provider. The plugin restarts when one appears or leaves.
- `extensionPoint<T>(id)` gives a [view](#contributions).
- `event<T>(id)` is not listed in `requires`.

## Configuration {#configuration}

Configuration is data. Without a schema, annotate the second parameter of `setup` with its type. With a schema, you can use any library that implements [Standard Schema](https://standardschema.dev), for example Zod:

```ts
const cache = definePlugin({
  name: "cache",
  configuration: z.object({ capacity: z.number().int().positive().default(64) }),
  setup(_context, { capacity }) {},
});
```

- `host.plan` validates and transforms the configuration. If it is invalid, the whole change is refused and running plugins are not affected.
- Every start receives a copy of its own. Changing it does not affect the next start.
- Copies are made with `structuredClone`. They can contain primitives (but no symbols), arrays, objects, `Map`, `Set`, dates, regular expressions, errors and binary data. An instance of a class becomes a plain object.
- Anything else, such as a function, shared memory or a `Blob`, throws a `DataCloneError`. Pass it as a Service.

## Extension points {#contributions}

`contributions.add(point, key, value)` adds an entry and returns an object to `update(value)` or `remove()` it. Within one extension point, an Installation can use each `key` once. The entry becomes visible when the start has succeeded, and disappears when the plugin stops.

A plugin that requires an extension point receives a view of it:

```ts
const palette = definePlugin({
  name: "palette",
  requires: { commands: Commands },
  setup({ dependencies: { commands } }) {
    commands.subscribe(() => render(commands.get().map(({ value }) => value.title)));
  },
});
```

- `get()` returns the current entries in the order of installation. Each has an `installation`, a `key` and a `value`. The array stays the same until an entry changes.
- `subscribe(listener)` calls the listener after every change and ends when the plugin stops.
- `use(entry, callback)` runs contributed code, see [borrowing](./application-code.md#borrow).

Read `value` directly to display it. To call a function in it, go through `use`, so that the plugin that contributed it cannot stop halfway.

## Events {#events}

`events.on(event, listener)` registers a listener and returns the function that removes it. The listener takes effect when the start has succeeded and ends when the plugin stops.

`events.emit(event, payload)` calls all listeners in the order of installation and waits until every one has finished. If any of them fail, it rejects with an `AggregateError`, and the others are not affected. A plugin cannot emit before its own start has succeeded and gets `INSTANCE_NOT_RUNNING` if it tries.

Listeners and contributions belong to the plugin that registers them and end with it. Pass a [child Lifetime](./lifetime.md) as the last argument to end them earlier.

## Logging and metadata

`logger` has the methods `debug`, `info`, `warn` and `error`, which write to the `log` option of `createHost`. `metadata` contains `hostName`, `installationId`, `pluginName` and `generation`. The `generation` tells the executions of one Installation apart.
