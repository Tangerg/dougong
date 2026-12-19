# Writing plugins

`definePlugin` accepts `name`, an optional Standard Schema `configuration`, `requires`, `provides` and `setup(context, configuration)`. The value returned by `setup` must match `provides` exactly.

```ts
import { definePlugin } from "dougong";
import { event, extensionPoint } from "dougong/contracts";

const COMMANDS = extensionPoint<{ title: string; run(): Promise<string> }>("editor/commands");
const SAVED = event<{ file: string }>("editor/saved");

const editor = definePlugin({
  name: "editor.main",
  requires: { storage: STORAGE, commands: COMMANDS },
  setup({ dependencies, lifetime, events, contributions }) {
    const session = lifetime.child("session");
    session.defer(() => closeSession());
    events.on(SAVED, ({ file }) => markSaved(file));
    contributions.add(COMMANDS, "save", {
      title: "Save",
      run: () => dependencies.storage.save(),
    });
  },
});
```

## Declarations

`requires` and `provides` are the only source of dependencies and provisions; setup's parameter annotations and return value cannot add undeclared contracts. Aliases must be definite string keys. The Promise protocol reserves `then`, so it cannot be a `provides` alias. Write an optional Service as `requires: { cache: optional(CACHE) }`; when nothing provides it, `context.dependencies.cache` is `undefined`.

Pass the value returned by `definePlugin` to `change.install` or `change.replace`. Spreading an object loses the captured declaration's identity, so rename with `definePlugin({ ...plugin, name: "renamed" })`. To choose an implementation dynamically, define complete Plugins and choose between them; do not combine separately chosen `provides` and `setup` values.

## Configuration {#configuration}

Without a schema, installation input reaches `setup` unchanged. Declare one configuration type, such as `definePlugin<{ port: number }>(...)`. When input and output differ, use a Standard Schema to perform the conversion. Its input type determines the installation configuration and its output type determines the second argument to `setup`.

A validator returns `{ value }` on success and `{ issues }` on failure. The `issues` array signals failure even when empty. Each issue has a string `message` and an optional `path` array of property keys or `{ key }` objects. Planning rejects a malformed result or issue with a `TypeError`.

Configuration accepts plain records, dense arrays, strings, finite numbers, booleans and null. Capture reads each own enumerable string field once, omits record fields whose value is `undefined` and freezes the result. Class instances (including Map and Date), functions, symbol values, cycles, sparse arrays and `undefined` array elements are invalid.

`captureConfiguration` reuses configuration subtrees captured by the same copy of Core. A shallow copy from `capturePlainRecord` or `captureDataArray` in `dougong/advanced` qualifies only when every member is a configuration primitive or an already captured configuration value. Core reads application-frozen inputs afresh.

Keep resources in a Lifetime. Both input capture and schema output capture reject records or arrays that expose a `Symbol.dispose` or `Symbol.asyncDispose` key, without reading or invoking the release method. The schema runs once during planning. Start, restart and rollback all use the validated output, and `setup` receives a deeply read-only view.

## Resources, events and contributions

Give runtime resources to the Lifetime as you acquire them: standard resources to `lifetime.use`, cleanup functions to `lifetime.defer`, and asynchronous creation to `lifetime.acquire`. See [Lifetime and resources](./lifetime.md).

Listeners and contributions belong to the current Instance by default and can also take a child Lifetime, for example `events.on(SAVED, listener, session)`; closing that subtree withdraws them. Listeners and contributions registered by a candidate Instance become visible only after the whole execution commits, and calling `events.emit` in a candidate setup fails with `EVENT_BEFORE_COMMIT`.

`events.emit` skips listeners whose owner is sealed, waits for every invoked listener and aggregates their errors. Each call borrows the listener's owner. Hand work that should outlive the broadcast to a Task with `lifetime.spawn`.

## Describing declarations for documentation and agents

```ts
const description = describePlugin(plugin);
const serialized = JSON.stringify(description);
```

`describePlugin` extracts aliases and contract identities from `requires` and `provides`; configuration that supports Standard JSON Schema can export its input and output schemas. Describing calls no validator and runs no plugin. Example 05 shows why a validator-only configuration reports `unavailable`.
