# External plugin delivery

Platform composes Dougong's public API to manage delivery facts, selection intent, loading, admission and activation. Catalog owns immutable Artifacts; Registration owns selection. Actual running origin is read directly from the Core Installation's `origin`.

Manifest `dependencies` is a plain object with Registration names as keys and semver ranges as values, such as `{ formatter: "^1.0.0" }`. Omit it for an Artifact with no dependencies.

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

Preview checks declaration data only; admission, module validation, configuration validation and Core binding checks run during activation. Catalog browsing, selection and preview do not execute plugin code. Lazy activation publishes no executable placeholder. Applications render discoverable Manifest data, activate, then borrow real capabilities.

Authorization has two precise boundaries: `load` before module evaluation, and `activate` after Core planning and before handing the plan to Core. Custom `Authorizer` receives Artifact identity, operation and AbortSignal. If the selected Group disappears or the Host enters quarantine during load admission or module loading, Platform ends the wait immediately and aborts the adapter signal. Unrelated Host commits do not cancel loading. One activation loads its Artifacts concurrently and then authorizes their `activate` requests concurrently, so it waits for the slowest rather than the sum; the first failure ends the remaining waits and becomes the activation's error. Cancelling an activation also stops waiting for a non-cooperative loader, validator or authorizer. After `host.apply` begins, the caller receives the actual Core outcome.

To update, add another Artifact and select it. Selection intent may lead execution. A native change can alter the committed Manifest even on the same Installation with the same revision; the next activation restores the selected declaration before treating dependent versions as satisfied. `selectedArtifact` and `activeOrigin` express that difference without copying an additional active Manifest.

```ts
const [selected] = await platform.select([nextArtifact]);
await platform.activate([selected, another], { remove: [obsolete] });
```

Applications can reconcile selections with `platform.registrations()` instead of maintaining another name-to-handle registry. Use diagnostics to render state, and this read-only membership list to select command targets.

`platform.catalog.list()` and `platform.registrations()` each return the same frozen array until their membership changes. Reselecting an Artifact under the same name updates the existing Registration. Retained handles reflect the new selection. Keep a diagnostic snapshot for historical state.

Submit related targets as one `select([firstArtifact, secondArtifact])` request. Platform validates the complete batch before changing selections and returns Registrations in input order. A foreign or withdrawn Artifact, or duplicate name, rejects the whole batch. Subscription and cancellation callbacks see the complete new selection. An empty batch changes nothing, and omitted Registrations are not implicitly removed.

Combined additions, updates and removals compile to one Core Plan. A removal on its own passes no activation roots: `platform.activate([], { remove: [obsolete] })`. Deleting a Catalog entry forgets discovery data; it does not implicitly remove selected or running capabilities.

A separate Host is an assembly boundary. `importPlugin` in the same realm is not a permission sandbox. Untrusted-code execution requires a separate process, Worker or WASM executor with explicit permissions, communication and termination protocols.

## Capture module specifiers in artifact declarations

The built-in `importPlugin` accepts only string module specifiers and rejects `URL` objects at runtime. Read `url.href` when declaring an Artifact instead of retaining a mutable URL until asynchronous admission completes:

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

Mutating the original URL cannot change the captured string. To change the loading target, add another Artifact revision, select it and activate it. Native import caching still applies; a new Artifact revision does not automatically clear the cache for the same module specifier.

The generic `Loader<Reference>` protocol still permits opaque object identities. Platform preserves that identity without deep-cloning it or guessing its meaning; the corresponding Loader defines how its reference stably identifies an artifact. The string contract of `importPlugin` does not change those Loaders' reference models.

## Deriving activation from action declarations

Application `ActionDeclaration` data owns command IDs and titles. Examples 08 and 10 derive discoverable metadata, contribution identity and the `actions.map(actionActivation)` list from those same declarations. Setup combines the real handler into each contribution. Triggers call `actionActivation(action)` too, avoiding a second handwritten event list.

A fixed startup policy, requested permissions and version ranges are independent delivery facts and remain explicit. Do not guess runtime protocols from erased TypeScript interfaces.
