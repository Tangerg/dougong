# Loading external plugins

`@dougongjs/platform` installs plugins that are not bundled with the application. The application chooses a build of each plugin. When one is needed, the Platform authorizes it, loads it and installs it in the Host.

```sh
npm install @dougongjs/platform @dougongjs/reactive
```

```ts
import { allowPermissions, createPlatform, importPlugin } from "@dougongjs/platform";

const platform = createPlatform({
  id: "extensions",
  host,
  apiVersion: "1.2.0",
  load: importPlugin,
  authorize: allowPermissions("files:write"),
});

platform.select({
  revision: "sha256-4f1c9a",
  manifest: {
    name: "exporter",
    version: "1.0.0",
    activation: ["command:export"],
    permissions: ["files:write"],
  },
  reference: "https://plugins.example/exporter-1.0.0.js",
});
await platform.deliver({ event: "command:export" });
```

The `PlatformOptions` of `createPlatform(options)`:

| Option | Meaning |
| --- | --- |
| `id` | The name of the Platform. Its Installations have the ids `id/plugin name` |
| `host` | The Host that receives the plugins |
| `apiVersion` | The version of the API that the application offers to plugins |
| `load(reference)` | A `Loader` that returns the plugin declaration. `importPlugin` imports the default export of an ES module |
| `authorize(artifact)` | An `Authorizer` that throws to refuse. Without it, plugins that need any permission are refused |
| `configure(artifact)` | Returns the configuration when a plugin is installed or updated |

## Artifacts

An `Artifact` is one build of a plugin and has three parts:

- `revision` tells the builds of a name apart. Change it whenever the content changes. A hash of the content works well.
- `manifest` describes the plugin before it is loaded, usually in a JSON file next to the module.
- `reference` is what `load` needs to find the module, for example a URL.

| `Manifest` field | If omitted | Meaning |
| --- | --- | --- |
| `name`, `version` | Required | The name of the plugin and its semantic version |
| `apiVersion` | `"*"` | The versions of the application's API that it works with |
| `activation` | `["startup"]` | The events that need it |
| `permissions` | `[]` | The permissions it needs |
| `dependencies` | `{}` | The plugins that have to be installed with it, and their version ranges |

A version range also contains the prereleases in it: `^1.0.0` contains `1.1.0-beta.1`, but not `2.0.0-beta.1`.

`select` takes an `ArtifactInput`. It uses `defineManifest` to check and copy the `ManifestInput` and to fill in what is omitted. A build tool can call `defineManifest` earlier.

## Selecting and delivering

`platform.select(...artifacts)` decides which build to install from now on, one for each name. Two of them in one call throw a `TypeError`. It only checks the manifest and the API version. It does not run plugin code or change the Host. `platform.deselect(...names)` withdraws the choice.

`platform.deliver(delivery, signal?)` makes the Host match the `Delivery`:

| Field | After the delivery |
| --- | --- |
| `event` | Every plugin that lists this event in its activation is installed |
| `install` | These plugins are installed |
| `remove` | These plugins are not installed. This takes precedence over the other two |

The plugins to install are brought to the selected build together with their dependencies. If the Host already matches, nothing happens, so you can deliver whenever the event occurs.

- **Update**: `select` the new build, and `deliver({ install: [name] })` when it suits you.
- **Uninstall**: `deselect(name)`, then `deliver({ remove: [name] })`.
- **Preview**: `platform.preview(delivery)` returns a `DeliveryPreview`. Its `changes` list each `DeliveryChange` that would be made, and its `problems` list each `DependencyProblem` that prevents the delivery.

## Failures

A delivery makes one commit. It takes effect as a whole or changes nothing. If an authorization or a load fails, it rejects with `ARTIFACT_UNAVAILABLE`, and `details.failures` lists every plugin that failed. If one failure should not hold back the others, deliver the plugins one by one:

```ts
const { changes } = platform.preview({ event: "startup" });
await Promise.allSettled(changes.map(({ name }) => platform.deliver({ install: [name] })));
```

- An Artifact is authorized and loaded once. If that failed, the next delivery tries again.
- Several deliveries load at the same time, and the first one that has loaded commits first. If their order matters, wait for one before you start the next.
- If a command of the application meets a commit, whichever comes second is refused with `HOST_BUSY` or `PLAN_STALE`.
- The `signal` ends loading and waiting. Once the commit has begun, the Host [returns to its previous state](./transactions.md#execution).
- The `setup` of a plugin must not wait for a delivery, because the commit waits for that `setup`.

## Approving by effect {#approval}

`authorize` decides before loading whether a build may be used. To decide by what a delivery would do, give the Platform a `host` that asks before it commits:

```ts
const platform = createPlatform({
  ...options,
  host: {
    ...host,
    async apply(plan, signal) {
      await approve(plan.changes, signal);
      await host.apply(plan, signal);
    },
  },
});
```

`plan.changes` also lists the plugins that [restart because of it](./transactions.md). The `previousOrigin` and `origin` of a change say where its plugin comes from before and after. For a plugin that the Platform installs this is an `ArtifactOrigin`, whose `revision` and `manifest` are the build that is about to be installed. Do not use `selected` from `platform.diagnostics` instead: it is the choice for later deliveries, and can change while you wait for the approval.

The `signal` aborts when the delivery is cancelled. If `approve` throws, nothing changes, and another delivery does not load the modules again. If the Host commits something else while you wait for the approval, the delivery is refused with `PLAN_STALE`, and the next one asks again.

## State and configuration

`platform.diagnostics` is a [`Readable`](./reactive.md#readable) with a `PluginSnapshot` for every plugin that is selected or installed: `name`, `installation`, `selected` and `installed`. `installed` is the `ArtifactOrigin` found in the Host, with the `revision` and `manifest` that are installed. Look up the `installation` in `host.diagnostics` for its status and failures.

The `configure` option is only called to install or update. To change settings later, use the edit from Core: `host.plan([configure("extensions/exporter", settings)])`.

## Permissions are not a sandbox

Authorization comes before loading, and `allowPermissions` refuses every permission that is not listed. Once a module is loaded, it can do whatever the application can do. Put code you do not trust behind [a real boundary](./concepts.md#boundaries).
