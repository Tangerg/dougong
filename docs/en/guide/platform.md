# External plugin delivery

Platform composes Dougong's public API to discover, select, load, admit and activate delivered plugins. The Catalog owns immutable Artifacts, a Registration owns the selection, and the origin actually running is read directly from the Core Installation's `origin`.

```ts
import { asyncDisposeSymbol } from "dougong";
import { createPlatform, memoryLoader, allowPermissions } from "@dougongjs/platform";

const platform = createPlatform({
  id: "editor-plugins",
  host,
  apiVersion: "1.0.0",
  load: memoryLoader([["formatter-module", formatter]]),
  authorize: allowPermissions(["workspace:read"]),
});
const artifact = platform.catalog.add({
  revision: "formatter-content-1",
  manifest: {
    name: formatter.name,
    version: "1.0.0",
    permissions: ["workspace:read"],
    activation: ["command:format"],
  },
  reference: "formatter-module",
});
const [registration] = await platform.select([artifact]);
const preview = platform.preview([registration]);
await platform.activate("command:format");
await platform[asyncDisposeSymbol]();
```

Manifest `dependencies` maps Registration names to semver ranges, such as `{ formatter: "^1.0.0" }`.

## Preview and activation

Browsing the Catalog, selecting and previewing never execute plugin code. `preview` checks only the delivery dependencies in declaration data; admission, module validation, configuration validation and Core binding all happen during activation. Before lazy activation there is no executable placeholder, so the application presents discoverable information from the Manifest.

Authorization happens at two boundaries: `load` before a module is evaluated, and `activate` after Core planning and before commit. One activation loads all its Artifacts concurrently and then authorizes them concurrently; the first failure ends the remaining waits. An Authorizer that asks the user one request at a time should serialize its own calls. Aborting an activation ends the waits on loaders, validators and authorizers; once it reaches `host.apply`, the caller receives Core's actual result.

## Updates and removal

To update, add a new Artifact revision and select it. Selection may run ahead of execution: `registration.selectedArtifact` is the choice and `registration.snapshot?.activeOrigin` is the origin Core actually committed, which can differ after a failed replacement.

```ts
const [selected] = await platform.select([nextArtifact]);
await platform.activate([selected, another], { remove: [obsolete] });
```

Submit related targets in one `select([first, second])` call; Platform validates the whole set before changing the selection. Additions, updates and removals in one call compile to one Core Plan; for removal alone write `platform.activate([], { remove: [obsolete] })`. Withdrawing an Artifact from the Catalog only affects discovery and never removes selected or running capabilities. `platform.registrations()` lists the current handles, so the application needs no separate name-to-handle map.

## Loading ES modules

The built-in `importPlugin` accepts only string module specifiers. Read `url.href` when creating the Artifact, and add a new revision to change the load target:

```ts
import { createPlatform, importPlugin } from "@dougongjs/platform";

const importedPlugins = createPlatform({
  id: "imported-plugins",
  host,
  apiVersion: "1.0.0",
  load: importPlugin,
});
const artifact = importedPlugins.catalog.add({
  revision: "formatter-content-1",
  manifest: { name: "formatter", version: "1.0.0" },
  reference: new URL("./formatter.js", import.meta.url).href,
});
```

The module cache follows native import. `importPlugin` in the same realm is not a permission sandbox; running untrusted code requires a process, Worker or Wasm executor with its own communication and termination protocol.

## Deriving activation from action declarations

Examples 08 and 10 derive discoverable metadata, contribution identities and the `actions.map(actionActivation)` activation list from the application's `ActionDeclaration` data, and triggers call `actionActivation(action)` instead of repeating handwritten event strings. Startup policy, permissions and version ranges are independent delivery facts and stay explicit.
